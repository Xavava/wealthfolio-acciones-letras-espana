import type { Account, ActivityDetails } from "@wealthfolio/addon-sdk";
import { IN_TYPES, OUT_TYPES } from "../lib/banks";
import { findPortfolios } from "../lib/movements";
import type { Cents } from "../lib/tariff";
import { isLinked, readMarker, time, toCents } from "../lib/wealthfolio";

/** 1 unit = 1 Letra, always priced at its face value: see LETRA_VALUE. */
export const LETRAS_ASSET = {
  symbol: "LETRAS",
  name: "Letras del Tesoro",
  kind: "INVESTMENT",
  instrumentType: "BOND",
  quoteMode: "MANUAL",
  quoteCcy: "EUR",
} as const;

/** Face value of one Letra: they are issued and redeemed whole. */
export const LETRA_VALUE: Cents = 1000_00;

/** What the bank's description always contains, whatever BBVA does with the Ñ. */
export const BANK_KEYWORD = "BANCO DE ESPA";

/** The bank movement each leg belongs to, saved in the leg's own metadata. */
export const MARKER = "letrasTesoro";

/**
 * The activities created in the Letras account for one bank movement:
 * the cash transfer, the purchase or redemption, and the interest.
 */
export type LegRole = "transfer" | "trade" | "interest";

export interface Leg {
  role: LegRole;
  activityType: "TRANSFER_IN" | "TRANSFER_OUT" | "BUY" | "SELL" | "INTEREST";
  amount: Cents;
  /** Face value of the Letras bought or redeemed; only for the trade leg. */
  nominal?: Cents;
  fee?: Cents;
  description: string;
}

export interface Movement {
  id: string;
  activity: ActivityDetails;
  /** Money that left the bank account for a purchase, or that came back. */
  direction: "out" | "in";
  amount: Cents;
  /** Capital bought or given back. 0 when the money is only interest. */
  nominal: Cents;
  /** The bank does not say how much is capital: the user can correct it. */
  nominalEditable: boolean;
  /** What the Banco de España kept before sending the money: see commissionOf. */
  fee: Cents;
  /** Text added to tell apart similar movements on the same day ("", " (2)"…). */
  suffix: string;
  status: "pending" | "partial" | "registered";
  /** Already a transfer, but not one this add-on made. */
  foreignTransfer: boolean;
  /** Legs already saved, by role, with their activity id. */
  saved: Partial<Record<LegRole, string>>;
}

export const BANK_TYPES = [...OUT_TYPES, ...IN_TYPES];

/** How many Letras a face value is. */
export const letrasIn = (nominal: Cents): number => nominal / LETRA_VALUE;

/** Face value of a purchase or redemption already saved. */
export function nominalOfTrade(trade: ActivityDetails): Cents {
  return toCents(Number(trade.quantity ?? 0) * Number(trade.unitPrice ?? 0));
}

/**
 * Tells what a bank movement is from its description, or undefined when it has
 * nothing to do with the Letras. BBVA writes the accents and the Ñ in several
 * ways ("SUSCRIPCIÓN", "SUSCRIPCIoN", "ESPA A"), hence the loose patterns.
 */
export function classify(
  activityType: string,
  bankText: string | null | undefined,
): "purchase" | "leftover" | "payment" | undefined {
  const text = bankText ?? "";
  if (!/BANCO DE ESPA/i.test(text)) return undefined;
  if (OUT_TYPES.includes(activityType)) {
    return /SUSCRIPCI.{1,2}N DE D/i.test(text) ? "purchase" : undefined;
  }
  if (IN_TYPES.includes(activityType)) {
    if (/SOBRANTES POR SUSCRIPCIONES/i.test(text)) return "leftover";
    if (/SALDOS DEUDA P.{1,2}BLICA ANOTADA/i.test(text)) return "payment";
  }
  return undefined;
}

/**
 * The bank's text is in the description since Wealthfolio 3.14.0, and in the
 * note in what was saved before or by hand. Each one is read on its own.
 */
function classifyActivity(activity: ActivityDetails): ReturnType<typeof classify> {
  return (
    classify(activity.activityType, activity.description) ??
    classify(activity.activityType, activity.comment)
  );
}

/**
 * How much of a payment is capital. The Banco de España sends the same text for
 * a redemption and for the difference of a renewal, so this goes by the amount:
 * close to a multiple of 1.000 € (a small commission below, or some interest
 * above) is a redemption; anything else is only interest.
 */
export function suggestNominal(amount: Cents): Cents {
  const nominal = Math.round(amount / LETRA_VALUE) * LETRA_VALUE;
  const plausible = nominal > 0 && amount >= nominal * 0.99 && amount <= nominal * 1.1;
  return plausible ? nominal : 0;
}

/**
 * Whether the user's correction makes sense: whole Letras, and not more capital
 * than the money received (there may be a commission, but a small one).
 */
export function isValidNominal(nominal: Cents, amount: Cents): boolean {
  return (
    Number.isInteger(nominal) &&
    nominal >= 0 &&
    nominal % LETRA_VALUE === 0 &&
    nominal * 0.95 <= amount
  );
}

/**
 * The commission already taken off a payment: 0,15 % of what the Banco de España
 * transfers, between 0,90 € and 200 €. It applies to redemptions and to the
 * difference of a renewal, not to what is left over from a new purchase.
 */
export function commissionOf(received: Cents): Cents {
  return Math.min(Math.max(Math.round((received * 0.0015) / 0.9985), 90), 200_00);
}

/** The interest and the commission in a movement that gives back `nominal`. */
export function breakdown(movement: Movement, nominal: Cents): { interest: Cents; fee: Cents } {
  if (movement.direction === "out") return { interest: 0, fee: 0 };
  const interest = movement.amount + movement.fee - nominal;
  return interest >= 0
    ? { interest, fee: movement.fee }
    : { interest: 0, fee: nominal - movement.amount };
}

/**
 * The activities a movement needs in the Letras account, in the order they have
 * to be created: Wealthfolio applies the ones with the same time in that order,
 * so the money always arrives before it is spent.
 */
export function buildLegs(movement: Movement, nominal: Cents): Leg[] {
  const { amount, suffix } = movement;
  if (movement.direction === "out") {
    const description = `Compra de Letras del Tesoro${suffix}`;
    return [
      { role: "transfer", activityType: "TRANSFER_IN", amount, description },
      { role: "trade", activityType: "BUY", amount, nominal: amount, description },
    ];
  }

  const transfer = (description: string): Leg => ({
    role: "transfer",
    activityType: "TRANSFER_OUT",
    amount,
    description,
  });
  // In every leg the amount is what is left after the commission.
  const { interest, fee } = breakdown(movement, nominal);
  const interestLeg: Leg = {
    role: "interest",
    activityType: "INTEREST",
    amount: interest,
    description: `Intereses de Letras del Tesoro${suffix}`,
  };
  if (nominal === 0) {
    return [{ ...interestLeg, amount, fee }, transfer(interestLeg.description)];
  }

  const description = `Devolución de Letras del Tesoro${suffix}`;
  return [
    { role: "trade", activityType: "SELL", amount: nominal - fee, nominal, fee, description },
    ...(interest > 0 ? [interestLeg] : []),
    transfer(description),
  ];
}

/**
 * Puts together the bank movements and what the Letras account already has for
 * each of them, oldest first. A movement that was left half done comes back as
 * "partial", so registering it again only adds what is missing.
 */
export function buildMovements(
  bankActivities: ActivityDetails[],
  letrasActivities: ActivityDetails[],
): Movement[] {
  const legs = new Map<string, Partial<Record<LegRole, ActivityDetails>>>();
  for (const activity of letrasActivities) {
    const marker = readMarker<LegRole>(activity, MARKER);
    if (!marker) continue;
    legs.set(marker.movement, { ...legs.get(marker.movement), [marker.role]: activity });
  }

  const own = new Set(letrasActivities.map((activity) => activity.id));
  const repeated = new Map<string, number>();
  const movements: Movement[] = [];
  const sorted = [...bankActivities].sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id));
  for (const activity of sorted) {
    const kind = classifyActivity(activity);
    const amount = toCents(activity.amount);
    if (!kind || own.has(activity.id) || amount === 0 || activity.currency !== "EUR") continue;

    const direction = kind === "purchase" ? "out" : "in";
    // Wealthfolio refuses two equal activities on the same UTC day, whatever their time. Two
    // redemptions may differ only in the interest, and their capital would be the same.
    const day = new Date(activity.date).toISOString().slice(0, 10);
    const key = direction === "out" ? `${day}|${amount}` : day;
    const position = (repeated.get(key) ?? 0) + 1;
    repeated.set(key, position);

    const found = legs.get(activity.id) ?? {};
    const started = Object.keys(found).length > 0;
    let nominal = 0;
    if (kind === "purchase") nominal = amount;
    else if (found.trade) nominal = nominalOfTrade(found.trade);
    else if (kind === "payment" && !started) nominal = suggestNominal(amount);

    const movement: Movement = {
      id: activity.id,
      activity,
      direction,
      amount,
      nominal,
      nominalEditable: kind === "payment" && !started && amount >= LETRA_VALUE * 0.9,
      fee: kind === "payment" ? commissionOf(amount) : 0,
      suffix: position > 1 ? ` (${position})` : "",
      status: "pending",
      foreignTransfer: false,
      saved: Object.fromEntries(
        Object.entries(found).map(([role, leg]) => [role, leg.id]),
      ) as Movement["saved"],
    };
    const isTransfer = activity.activityType.startsWith("TRANSFER_");
    if (started) {
      const complete = buildLegs(movement, nominal).every((leg) => movement.saved[leg.role]);
      movement.status = complete && isTransfer && isLinked(activity) ? "registered" : "partial";
    } else {
      movement.foreignTransfer = isTransfer;
    }
    movements.push(movement);
  }
  return movements;
}

function isLetrasTrade(activity: ActivityDetails): boolean {
  return (
    activity.assetSymbol === LETRAS_ASSET.symbol && ["BUY", "SELL"].includes(activity.activityType)
  );
}

/**
 * The selected redemptions that give back more capital than there was at that
 * moment, counting what the Letras account already has and the selected purchases.
 */
export function findOversold(
  movements: Movement[],
  letrasActivities: ActivityDetails[],
  selected: ReadonlySet<string>,
  nominalOf: (movement: Movement) => Cents,
): Set<string> {
  const events: { at: number; change: Cents; id?: string }[] = [];
  for (const activity of letrasActivities) {
    if (!isLetrasTrade(activity)) continue;
    const nominal = nominalOfTrade(activity);
    events.push({
      at: time(activity),
      change: activity.activityType === "BUY" ? nominal : -nominal,
    });
  }
  for (const movement of movements) {
    if (!selected.has(movement.id) || movement.saved.trade) continue;
    const nominal = nominalOf(movement);
    if (nominal === 0) continue;
    events.push({
      at: time(movement.activity),
      change: movement.direction === "out" ? nominal : -nominal,
      id: movement.id,
    });
  }
  events.sort((a, b) => a.at - b.at || b.change - a.change);

  const oversold = new Set<string>();
  let held = 0;
  let lastReturn: string | undefined;
  for (const event of events) {
    held += event.change;
    if (event.change < 0 && event.id) lastReturn = event.id;
    if (held < 0 && lastReturn) oversold.add(lastReturn);
  }
  return oversold;
}

export interface Totals {
  /** Face value of the Letras bought and given back so far. */
  bought: Cents;
  returned: Cents;
  interest: Cents;
  fees: Cents;
  /** Year of the oldest one. */
  since?: number;
}

/** What the Letras account adds up to. Its amounts are already net of the commission. */
export function summarize(letrasActivities: ActivityDetails[]): Totals {
  const totals: Totals = { bought: 0, returned: 0, interest: 0, fees: 0 };
  for (const activity of letrasActivities) {
    const fee = toCents(activity.fee);
    if (activity.activityType === "INTEREST") {
      totals.interest += toCents(activity.amount) + fee;
    } else if (isLetrasTrade(activity)) {
      totals[activity.activityType === "BUY" ? "bought" : "returned"] += nominalOfTrade(activity);
    } else {
      continue;
    }
    totals.fees += fee;
  }
  if (letrasActivities.length > 0) {
    totals.since = new Date(Math.min(...letrasActivities.map(time))).getFullYear();
  }
  return totals;
}

export type LetrasAccount =
  | { status: "ready"; account: Account }
  | { status: "missing" }
  | { status: "unsuitable"; account: Account };

/** The Letras need the same kind of account as the shares. */
const isSuitable = (account: Account): boolean => findPortfolios([account]).length > 0;

/** The account the user chose, whatever its name; without one, the one named after the Letras. */
export function findLetrasAccount(accounts: Account[], chosenId?: string | null): LetrasAccount {
  const chosen = accounts.find((account) => account.id === chosenId);
  if (chosen) return { status: isSuitable(chosen) ? "ready" : "unsuitable", account: chosen };
  const named = accounts.filter(
    (account) => !account.isArchived && /\bletras\b/i.test(account.name),
  );
  const suitable = named.find(isSuitable);
  if (suitable) return { status: "ready", account: suitable };
  return named.length > 0 ? { status: "unsuitable", account: named[0] } : { status: "missing" };
}
