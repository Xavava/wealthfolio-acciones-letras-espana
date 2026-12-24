import type { Account, ActivityDetails } from "@wealthfolio/addon-sdk";
import { findPortfolios } from "../lib/movements";
import type { Cents } from "../lib/tariff";
import { fromCents, linkBankMovement, readMarker, searchAll, type Host } from "../lib/wealthfolio";
import {
  BANK_KEYWORD,
  BANK_TYPES,
  LETRAS_ASSET,
  LETRA_VALUE,
  MARKER,
  buildLegs,
  findLetrasAccount,
  letrasIn,
  type LetrasAccount,
  type Movement,
} from "./movements";

const ACCOUNT_KEY = "letras";

export const saveAccount = (host: Host, accountId: string): Promise<void> =>
  host.storage.set(ACCOUNT_KEY, accountId);

/** Movements whose description or note names the Banco de España, in any account. */
export const readBankActivities = (host: Host): Promise<ActivityDetails[]> =>
  searchAll(host, { activityTypes: BANK_TYPES }, BANK_KEYWORD);

export const readLetrasActivities = (host: Host, account: Account): Promise<ActivityDetails[]> =>
  searchAll(host, { accountIds: [account.id] }, "");

export interface LetrasSetup {
  account: LetrasAccount;
  /** The accounts that can keep the Letras. */
  options: Account[];
  letrasActivities: ActivityDetails[];
  /** Names of other accounts with Letras already registered. */
  elsewhere: string[];
}

/**
 * The account of the Letras and what it has. The first time it is the one that already
 * has them, also when the separate Letras add-on registered them, and it is saved so it
 * can be renamed afterwards. Registering in one account what is already in another would
 * repeat it all, hence the look at the others: every activity made for the Letras says
 * "Letras del Tesoro".
 */
export async function readLetrasSetup(host: Host): Promise<LetrasSetup> {
  const [accounts, chosenId, named] = await Promise.all([
    host.accounts.getAll(),
    host.storage.get(ACCOUNT_KEY),
    searchAll(host, {}, LETRAS_ASSET.name),
  ]);
  const homes = new Map(
    named
      .filter((activity) => readMarker(activity, MARKER))
      .map(({ accountId, accountName }) => [accountId, accountName]),
  );
  const home = homes.size === 1 ? [...homes.keys()][0] : undefined;
  const account = findLetrasAccount(accounts, chosenId ?? home);
  const ready = account.status === "ready" ? account.account : undefined;
  if (ready && ready.id !== chosenId) await saveAccount(host, ready.id);
  if (ready) homes.delete(ready.id);

  return {
    account,
    options: findPortfolios(accounts),
    letrasActivities: ready ? await readLetrasActivities(host, ready) : [],
    elsewhere: [...new Set(homes.values())],
  };
}

/**
 * Registers one bank movement: creates what it lacks in the Letras account, turns
 * the bank movement into a transfer and links both. Wealthfolio saves each step
 * on its own, so if one fails the rest stays; the next search finds the movement
 * half done and registering it again carries on from there.
 */
export async function registerLetras(
  host: Host,
  movement: Movement,
  nominal: Cents,
  account: Account,
): Promise<void> {
  const { activity } = movement;
  const activityDate = new Date(activity.date).toISOString();
  let transferId = movement.saved.transfer;

  for (const leg of buildLegs(movement, nominal)) {
    if (movement.saved[leg.role]) continue;
    const created = await host.activities.create({
      accountId: account.id,
      activityType: leg.activityType,
      activityDate,
      currency: LETRAS_ASSET.quoteCcy,
      amount: fromCents(leg.amount),
      ...(leg.role === "transfer" ? {} : { asset: { ...LETRAS_ASSET } }),
      ...(leg.nominal
        ? { quantity: String(letrasIn(leg.nominal)), unitPrice: fromCents(LETRA_VALUE) }
        : {}),
      ...(leg.fee ? { fee: fromCents(leg.fee) } : {}),
      description: leg.description,
      metadata: { [MARKER]: { movement: movement.id, role: leg.role } },
    });
    if (leg.role === "transfer") transferId = created.id;
  }
  const transferType = movement.direction === "out" ? "TRANSFER_OUT" : "TRANSFER_IN";
  await linkBankMovement(host, activity, transferType, transferId);
}
