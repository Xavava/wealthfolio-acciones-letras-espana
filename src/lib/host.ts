import type { Account, ActivityDetails } from "@wealthfolio/addon-sdk";
import {
  MARKER,
  buildLegs,
  findPortfolios,
  type Draft,
  type Links,
  type Movement,
} from "./movements";
import { BANK_TYPES, KEYWORDS, isOutflow } from "./banks";
import { fromCents, linkBankMovement, searchAll, type Host } from "./wealthfolio";

const LINKS_KEY = "links";

export const saveLinks = (host: Host, links: Links): Promise<void> =>
  host.storage.set(LINKS_KEY, JSON.stringify(links));

const HIDDEN_KEY = "hidden";

export const saveHidden = (host: Host, hidden: string[]): Promise<void> =>
  host.storage.set(HIDDEN_KEY, JSON.stringify(hidden));

export interface Setup {
  portfolios: Account[];
  /** The accounts a portfolio can be linked to. */
  banks: Account[];
  links: Links;
  /** Portfolios without account the user does not want to see in the list. */
  hidden: string[];
}

/**
 * Links to accounts that are no longer there are left out, and so is the account of
 * the Letras: it is not a portfolio of shares.
 */
export async function readSetup(host: Host, letrasId?: string): Promise<Setup> {
  const [accounts, saved, savedHidden] = await Promise.all([
    host.accounts.getAll(),
    host.storage.get(LINKS_KEY),
    host.storage.get(HIDDEN_KEY),
  ]);
  const portfolios = findPortfolios(accounts).filter(({ id }) => id !== letrasId);
  const banks = accounts.filter(
    ({ accountType, isArchived }) => accountType === "CASH" && !isArchived,
  );
  const links = Object.entries(JSON.parse(saved ?? "{}") as Links).filter(
    ([portfolio, bank]) =>
      portfolios.some(({ id }) => id === portfolio) && banks.some(({ id }) => id === bank),
  );
  const linked = Object.fromEntries(links);
  // One with an account is always shown: its movements are being read.
  const hidden = (JSON.parse(savedHidden ?? "[]") as string[]).filter(
    (hiddenId) => !linked[hiddenId] && portfolios.some(({ id }) => id === hiddenId),
  );
  return { portfolios, banks, links: linked, hidden };
}

export interface Books {
  /** Everything in the portfolios. */
  activities: ActivityDetails[];
  /** The movements of the linked accounts that may be of shares. */
  bank: ActivityDetails[];
}

export async function readBooks(host: Host, { portfolios, links }: Setup): Promise<Books> {
  const linked = portfolios.filter(({ id }) => links[id]);
  // With no accounts, Wealthfolio would search in all of them.
  if (linked.length === 0) return { activities: [], bank: [] };

  const accountIds = [...new Set(linked.map(({ id }) => links[id]))];
  const keywords = [...KEYWORDS, ...linked.map(({ name }) => name)];
  const [activities, ...found] = await Promise.all([
    searchAll(host, { accountIds: portfolios.map(({ id }) => id) }, ""),
    ...keywords.map((keyword) =>
      searchAll(host, { activityTypes: BANK_TYPES, accountIds }, keyword),
    ),
  ]);
  const bank = new Map(found.flat().map((activity) => [activity.id, activity]));
  return { activities, bank: [...bank.values()] };
}

/**
 * Registers one bank movement: creates what it lacks in the portfolio, turns the
 * bank movement into a transfer and links both. Wealthfolio saves each step on
 * its own, so if one fails the rest stays; the next search finds the movement
 * half done and registering it again carries on from there.
 */
export async function registerMovement(
  host: Host,
  movement: Movement,
  draft: Draft,
): Promise<void> {
  const { activity, asset, portfolio } = movement;
  if ((!asset && movement.kind !== "custody") || !portfolio || draft.problem)
    throw new Error("Faltan datos de este movimiento");
  const activityDate = new Date(activity.date).toISOString();
  let transferId = movement.saved.transfer?.id;

  for (const leg of buildLegs(movement, draft)) {
    if (movement.saved[leg.role]) continue;
    const created = await host.activities.create({
      accountId: portfolio.id,
      activityType: leg.activityType,
      activityDate,
      currency: "EUR",
      amount: fromCents(leg.amount),
      ...(leg.role === "trade" && asset
        ? {
            // Only the id: with it, Wealthfolio can never create a new asset by mistake.
            asset: { id: asset.id },
            quantity: String(leg.shares),
            unitPrice: String(leg.price),
            fee: fromCents(leg.fee ?? 0),
            tax: fromCents(leg.tax ?? 0),
          }
        : {}),
      description: leg.description,
      metadata: {
        [MARKER]: { movement: movement.id, role: leg.role },
        ...(leg.charges?.length ? { charges: leg.charges } : {}),
      },
    });
    if (leg.role === "transfer") transferId = created.id;
  }
  const transferType = isOutflow(movement.kind) ? "TRANSFER_OUT" : "TRANSFER_IN";
  await linkBankMovement(host, activity, transferType, transferId);
}
