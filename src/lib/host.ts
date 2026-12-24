import type { Account, ActivityDetails, HostAPI } from "@wealthfolio/addon-sdk";
import {
  BANK_KEYWORD,
  BANK_TYPES,
  MARKER,
  buildLegs,
  fromCents,
  type Draft,
  type Movement,
} from "./movements";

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

/** The bank's movements of shares, in any account. */
export function readBankActivities(host: PortfolioHost): Promise<ActivityDetails[]> {
  return searchAll(host, { activityTypes: BANK_TYPES }, BANK_KEYWORD);
}

export function readPortfolio(host: PortfolioHost, account: Account): Promise<ActivityDetails[]> {
  return searchAll(host, { accountIds: [account.id] }, "");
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
  account: Account,
): Promise<void> {
  const { activity, asset } = movement;
  if (!asset || draft.problem) throw new Error("Faltan datos de este movimiento");
  const activityDate = new Date(activity.date).toISOString();
  let transferId = movement.saved.transfer?.id;

  for (const leg of buildLegs(movement, draft)) {
    if (movement.saved[leg.role]) continue;
    const created = await host.activities.create({
      accountId: account.id,
      activityType: leg.activityType,
      activityDate,
      currency: "EUR",
      amount: fromCents(leg.amount),
      ...(leg.role === "trade"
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

  const transferType = movement.kind === "purchase" ? "TRANSFER_OUT" : "TRANSFER_IN";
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
