import type { ActivityDetails, HostAPI } from "@wealthfolio/addon-sdk";
import type { Cents } from "./tariff";

/** The only five functions of Wealthfolio this add-on uses, and its own storage. */
export interface Host {
  accounts: Pick<HostAPI["accounts"], "getAll">;
  activities: Pick<HostAPI["activities"], "search" | "create" | "update" | "linkTransfer">;
  storage: Pick<HostAPI["storage"], "get" | "set">;
}

const PAGE_SIZE = 500;

export async function searchAll(
  host: Host,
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

/** Turns the bank movement into a transfer and links it with the one created for it. */
export async function linkBankMovement(
  host: Host,
  activity: ActivityDetails,
  transferType: "TRANSFER_IN" | "TRANSFER_OUT",
  transferId: string | undefined,
): Promise<void> {
  if (!transferId) throw new Error("Wealthfolio no ha devuelto la transferencia creada");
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
  await host.activities.linkTransfer(activity.id, transferId);
}

export function toCents(value: string | number | null | undefined): Cents {
  const cents = Math.round(Number(value ?? 0) * 100);
  return Number.isFinite(cents) ? Math.abs(cents) : 0;
}

/** Plain decimal text for the API: 499250 → "4992.5". */
export const fromCents = (cents: Cents): string => String(cents / 100);

export const time = (activity: ActivityDetails) => new Date(activity.date).getTime();

function readMetadata(activity: ActivityDetails): Record<string, unknown> {
  const raw: unknown = activity.metadata;
  if (typeof raw !== "string") return (raw ?? {}) as Record<string, unknown>;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** The bank movement an activity was created for, saved in its metadata under `name`. */
export function readMarker<Role extends string>(
  activity: ActivityDetails,
  name: string,
): { movement: string; role: Role } | undefined {
  const marker = readMetadata(activity)[name] as { movement?: string; role?: Role } | undefined;
  return marker?.movement && marker.role
    ? { movement: marker.movement, role: marker.role }
    : undefined;
}

/** Linking writes this on both sides; unlinking turns it into true. */
export function isLinked(activity: ActivityDetails): boolean {
  const flow = readMetadata(activity).flow as { is_external?: boolean } | undefined;
  return activity.activityType.startsWith("TRANSFER_") && flow?.is_external === false;
}

/** The error's message, without its final full stop. */
export function errorText(error: unknown): string {
  const text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : JSON.stringify(error);
  return text.trim().replace(/\.$/, "");
}
