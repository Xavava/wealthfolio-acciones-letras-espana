import type { Account, ActivityDetails, HostAPI } from "@wealthfolio/addon-sdk";
import {
  MARKER,
  buildLegs,
  findPortfolios,
  fromCents,
  type Draft,
  type Movement,
} from "./movements";
import { BANK_TYPES, KEYWORDS, isOutflow } from "./banks";

/** The only five functions of Wealthfolio this add-on uses. */
export interface PortfolioHost {
  accounts: Pick<HostAPI["accounts"], "getAll">;
  activities: Pick<HostAPI["activities"], "search" | "create" | "update" | "linkTransfer">;
}

const PAGE_SIZE = 500;

async function searchAll(
  host: PortfolioHost,
  filters: Parameters<HostAPI["activities"]["search"]>[2],
  keyword: string,
): Promise<ActivityDetails[]> {
  const all: ActivityDetails[] = [];
  for (let page = 0; ; page += 1) {
    const response = await host.activities.search(page, PAGE_SIZE, filters, keyword, undefined);
    all.push(...response.data);
    if (response.data.length < PAGE_SIZE || all.length >= response.meta.totalRowCount) return all;
  }
}

export interface Books {
  portfolios: Account[];
  /** Everything in the portfolios. */
  activities: ActivityDetails[];
  /** The bank movements that may be of shares; undefined if they were not asked for. */
  bank?: ActivityDetails[];
}

export async function readBooks(host: PortfolioHost, withMovements: boolean): Promise<Books> {
  const accounts = await host.accounts.getAll();
  const portfolios = findPortfolios(accounts);
  const banks = accounts.filter(({ accountType }) => accountType !== "SECURITIES");
  if (!withMovements || portfolios.length === 0) return { portfolios, activities: [] };
  // With no accounts, Wealthfolio would search in all of them.
  if (banks.length === 0) return { portfolios, activities: [], bank: [] };

  const ids = (list: Account[]) => list.map(({ id }) => id);
  const filters = { activityTypes: BANK_TYPES, accountIds: ids(banks) };
  const keywords = [...KEYWORDS, ...portfolios.map(({ name }) => name)];
  const [activities, ...found] = await Promise.all([
    searchAll(host, { accountIds: ids(portfolios) }, ""),
    ...keywords.map((keyword) => searchAll(host, filters, keyword)),
  ]);
  const bank = new Map(found.flat().map((activity) => [activity.id, activity]));
  return { portfolios, activities, bank: [...bank.values()] };
}

/**
 * Registers one bank movement: creates what it lacks in the portfolio, turns the
 * bank movement into a transfer and links both. Wealthfolio saves each step on
 * its own, so if one fails the rest stays; the next search finds the movement
 * half done and registering it again carries on from there.
 */
export async function registerMovement(
  host: PortfolioHost,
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
  if (!transferId) throw new Error("Wealthfolio no ha devuelto la transferencia creada");

  const transferType = isOutflow(movement.kind) ? "TRANSFER_OUT" : "TRANSFER_IN";
  if (activity.activityType !== transferType) {
    // Everything left out stays as it is: amount, the bank's reference, metadata.
    await host.activities.update({
      id: activity.id,
      accountId: activity.accountId,
      activityType: transferType,
      activityDate: activity.date,
      currency: activity.currency,
      comment: activity.comment ?? null,
    });
  }
  await host.activities.linkTransfer(movement.id, transferId);
}
