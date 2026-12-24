import type { Account, ActivityDetails } from "@wealthfolio/addon-sdk";
import {
  decimalsOf,
  dividendFeeOf,
  purchaseTaxOf,
  solveDividend,
  solvePurchase,
  tradeFeeOf,
  valueOf,
  vatOf,
  withholdingOf,
  type Cents,
} from "./tariff";

export type { Cents };

/** What every movement of shares has in the bank's text. */
export const BANK_KEYWORD = "VALORES - ";

/** The bank movement each leg belongs to, saved in the leg's own metadata. */
export const MARKER = "carteraValores";

export type Kind = "dividend" | "purchase" | "sale";

/** The activities created in the portfolio for one bank movement. */
export type LegRole = "transfer" | "trade";

/** A share the portfolio already has or had. */
export interface Asset {
  id: string;
  symbol: string;
  name: string;
}

export interface Movement {
  id: string;
  kind: Kind;
  activity: ActivityDetails;
  amount: Cents;
  /** The company as the bank writes it: "BANCO DE SABADELL". */
  company: string;
  /** Undefined when the portfolio has never had that company. */
  asset?: Asset;
  /** BBVA has its own tariff for its own shares. */
  ownShares: boolean;
  /** Text added to tell apart identical movements on the same day ("", " (2)"…). */
  suffix: string;
  status: "pending" | "partial" | "done";
  /** Already a transfer, but not linked to anything. */
  unlinkedTransfer: boolean;
  /** The portfolio already has the same operation, entered by hand. */
  alreadyThere: boolean;
  /** Legs already saved, by role. */
  saved: Partial<Record<LegRole, ActivityDetails>>;
}

const OUT_TYPES = ["WITHDRAWAL", "TRANSFER_OUT"];
const IN_TYPES = ["DEPOSIT", "TRANSFER_IN"];
export const BANK_TYPES = [...OUT_TYPES, ...IN_TYPES];

const DAY = 24 * 60 * 60 * 1000;
/** A hand-made entry may have another day than the bank's movement. */
const SAME_OPERATION = 7 * DAY;
/** Who gets a dividend is settled a few days before it is paid. */
const RECENT_TRADE = 10 * DAY;

export function toCents(value: string | number | null | undefined): Cents {
  const cents = Math.round(Number(value ?? 0) * 100);
  return Number.isFinite(cents) ? Math.abs(cents) : 0;
}

/** Plain decimal text for the API: 499250 → "4992.5". */
export const fromCents = (cents: Cents): string => String(cents / 100);

const time = (activity: ActivityDetails) => new Date(activity.date).getTime();

/**
 * Tells what a bank movement is, and of which company, from the bank's text:
 * "VALORES - ABONO DE DIVIDENDOS // DIVIDENDOS RECIBIDOS // 12345678-A.ENDESA".
 * The half-yearly custody fee also starts with "VALORES", and is left alone.
 */
export function classify(
  activityType: string,
  bankText: string | null | undefined,
): { kind: Kind; company: string } | undefined {
  const text = bankText ?? "";
  const company = /\d-[A-Z]\.\s*([^/|·]*[^/|·\s])\s*$/i.exec(text)?.[1];
  if (!company) return undefined;
  if (OUT_TYPES.includes(activityType)) {
    return /VALORES - CARGO POR COMPRA DE T/i.test(text)
      ? { kind: "purchase", company }
      : undefined;
  }
  if (!IN_TYPES.includes(activityType)) return undefined;
  if (/VALORES - ABONO DE DIVIDENDO/i.test(text)) return { kind: "dividend", company };
  if (/VALORES - ABONO POR VENTA DE T/i.test(text)) return { kind: "sale", company };
  return undefined;
}

/** "Telefónica, S.A." → "TELEFONICA". */
function plainName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[,\s]+S\.?\s?A\.?$/, "")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

/** The portfolio's share the bank's name stands for; undefined if none, or more than one, fits. */
export function findAsset(company: string, assets: Asset[]): Asset | undefined {
  const wanted = plainName(company);
  const only = (matches: Asset[]) => (matches.length === 1 ? matches[0] : undefined);
  return (
    only(assets.filter(({ name, symbol }) => [plainName(name), symbol].includes(wanted))) ??
    only(assets.filter(({ name }) => plainName(name).startsWith(`${wanted} `)))
  );
}

/** The shares that appear in the portfolio's activities. */
export function assetsOf(portfolio: ActivityDetails[]): Asset[] {
  const assets = new Map<string, Asset>();
  for (const { assetId, assetSymbol, assetName } of portfolio) {
    if (!assetId || !assetSymbol) continue;
    assets.set(assetId, { id: assetId, symbol: assetSymbol, name: assetName || assetSymbol });
  }
  return [...assets.values()];
}

function readMetadata(activity: ActivityDetails): Record<string, unknown> {
  const raw: unknown = activity.metadata;
  if (typeof raw !== "string") return (raw ?? {}) as Record<string, unknown>;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function readMarker(activity: ActivityDetails): { movement: string; role: LegRole } | undefined {
  const marker = readMetadata(activity)[MARKER] as
    { movement?: string; role?: LegRole } | undefined;
  return marker?.movement && marker.role
    ? { movement: marker.movement, role: marker.role }
    : undefined;
}

/** Linking writes this on both sides; unlinking turns it into true. */
function isLinked(activity: ActivityDetails): boolean {
  const flow = readMetadata(activity).flow as { is_external?: boolean } | undefined;
  return activity.activityType.startsWith("TRANSFER_") && flow?.is_external === false;
}

const TRADE_TYPE = { dividend: "DIVIDEND", purchase: "BUY", sale: "SELL" } as const;

/**
 * The bank movements of shares, oldest first, with what the portfolio already has
 * for each one. A linked movement is done, whoever linked it.
 */
export function buildMovements(
  bankActivities: ActivityDetails[],
  portfolio: ActivityDetails[],
): Movement[] {
  const legs = new Map<string, Movement["saved"]>();
  const byHand: ActivityDetails[] = [];
  for (const activity of portfolio) {
    const marker = readMarker(activity);
    if (marker)
      legs.set(marker.movement, { ...legs.get(marker.movement), [marker.role]: activity });
    else byHand.push(activity);
  }

  const own = new Set(portfolio.map(({ id }) => id));
  const assets = assetsOf(portfolio);
  const repeated = new Map<string, number>();
  const movements: Movement[] = [];
  const sorted = [...bankActivities].sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id));
  for (const activity of sorted) {
    // The bank's text is in the description since Wealthfolio 3.14.0; before, in the note.
    const found =
      classify(activity.activityType, activity.description) ??
      classify(activity.activityType, activity.comment);
    const amount = toCents(activity.amount);
    if (!found || own.has(activity.id) || amount === 0 || activity.currency !== "EUR") continue;

    const { kind, company } = found;
    // Wealthfolio refuses two equal activities on the same UTC day, whatever their time.
    const key = [new Date(activity.date).toISOString().slice(0, 10), kind, company, amount].join();
    const position = (repeated.get(key) ?? 0) + 1;
    repeated.set(key, position);

    const asset = findAsset(company, assets);
    const saved = legs.get(activity.id) ?? {};
    const started = saved.transfer !== undefined || saved.trade !== undefined;
    const complete = !started || (saved.transfer !== undefined && saved.trade !== undefined);
    const linked = isLinked(activity);
    movements.push({
      id: activity.id,
      kind,
      activity,
      amount,
      company,
      asset,
      ownShares: plainName(company) === "BBVA",
      suffix: position > 1 ? ` (${position})` : "",
      status: linked && complete ? "done" : started ? "partial" : "pending",
      unlinkedTransfer: !started && !linked && activity.activityType.startsWith("TRANSFER_"),
      alreadyThere:
        !started &&
        byHand.some(
          (other) =>
            asset !== undefined &&
            other.assetId === asset.id &&
            other.activityType === TRADE_TYPE[kind] &&
            toCents(other.amount) === amount &&
            Math.abs(time(other) - time(activity)) <= SAME_OPERATION,
        ),
      saved,
    });
  }
  return movements;
}

/** What the user typed for a movement; what is missing is proposed. */
export interface Typed {
  shares?: string;
  price?: string;
  tax?: string;
}

export type Problem = "asset" | "shares" | "price" | "tax" | "fee" | "held";
export type Doubt = "fee" | "decimals" | "recent";

/** A movement's figures, ready to save when there is no problem. */
export interface Draft {
  /** What the fields show. */
  fields: Required<Typed>;
  shares: number;
  /** The price, or the dividend per share. */
  price: number;
  gross: Cents;
  /** Withholding of a dividend, or tax on a purchase. */
  tax: Cents;
  /** Commission, without VAT. */
  fee: Cents;
  /** VAT on the commission; only dividends have it. */
  vat: Cents;
  /** Shares in the portfolio at that moment. */
  held: number;
  problem?: Problem;
  doubts: Doubt[];
}

const plain = (value: number, decimals: number) =>
  Number.isFinite(value) ? String(Number(value.toFixed(decimals))) : "";

/** Reads "3,576" and "3.576" alike. Empty or not a number: NaN. */
export function parseNumber(text: string): number {
  const clean = text.trim().replace(",", ".");
  return clean === "" ? Number.NaN : Number(clean);
}

/** Shares are whole, so in "2.500" the dot can only separate thousands. */
export function parseShares(text: string): number {
  const clean = text.trim();
  return parseNumber(/^\d{1,3}(\.\d{3})+$/.test(clean) ? clean.replace(/\./g, "") : clean);
}

/**
 * The commission is never typed: it is what is left between the value of the
 * shares, the tax and the money that moved, so the figures always add up.
 */
export function resolveDraft(
  movement: Movement,
  typed: Typed,
  held: number,
  tradedRecently: boolean,
): Draft {
  const { kind, amount, ownShares } = movement;
  const trade = movement.saved.trade;
  if (trade) {
    const shares = Number(trade.quantity);
    const price = Number(trade.unitPrice);
    const fields = { shares: plain(shares, 6), price: plain(price, 6), tax: "" };
    const gross = valueOf(shares, price);
    const base = { fields, shares, price, gross, held, vat: 0, doubts: [] };
    return { ...base, fee: toCents(trade.fee), tax: toCents(trade.tax) };
  }

  const sharesText = typed.shares ?? (kind === "dividend" && held > 0 ? String(held) : "");
  const shares = parseShares(sharesText);
  const validShares = Number.isInteger(shares) && shares > 0;

  let proposed: number | undefined;
  if (validShares && kind === "dividend") proposed = solveDividend(amount, shares, ownShares);
  if (validShares && kind === "purchase") proposed = solvePurchase(amount, shares, ownShares);
  const priceText = typed.price ?? plain(proposed ?? Number.NaN, 6);
  const price = parseNumber(priceText);
  const validPrice = price > 0;

  const gross = validShares && validPrice ? valueOf(shares, price) : 0;
  const usualTax =
    kind === "dividend" ? withholdingOf(gross) : kind === "purchase" ? purchaseTaxOf(gross) : 0;
  const taxText = typed.tax ?? (gross > 0 ? (usualTax / 100).toFixed(2) : "");
  const taxNumber = parseNumber(taxText);
  const tax = Math.round(taxNumber * 100);

  const rest = kind === "purchase" ? amount - gross - tax : gross - tax - amount;
  const fee = kind === "dividend" ? Math.round(rest / 1.21) : rest;
  const vat = rest - fee;

  let problem: Problem | undefined;
  if (!movement.asset) problem = "asset";
  else if (!validShares) problem = "shares";
  else if (!validPrice) problem = "price";
  else if (!(taxNumber >= 0)) problem = "tax";
  else if (rest < 0) problem = "fee";
  else if (kind === "sale" && shares > held) problem = "held";

  const doubts: Doubt[] = [];
  if (!problem) {
    const usualFee =
      kind === "dividend"
        ? dividendFeeOf(gross, ownShares)
        : tradeFeeOf(gross, ownShares && kind === "purchase");
    const usualRest = kind === "dividend" ? usualFee + vatOf(usualFee) : usualFee;
    if (Math.abs(rest - usualRest) > 1) doubts.push("fee");
    if (decimalsOf(price) > 4) doubts.push("decimals");
    if (kind === "dividend" && tradedRecently && typed.shares === undefined) doubts.push("recent");
  }
  const fields = { shares: sharesText, price: priceText, tax: taxText };
  return { fields, shares, price, gross, tax, fee, vat, held, problem, doubts };
}

const SHARE_SIGN: Record<string, number> = { BUY: 1, TRANSFER_IN: 1, SELL: -1, TRANSFER_OUT: -1 };

/**
 * The figures of every movement, oldest first: a selected purchase counts in the
 * shares of the dividends that come after it.
 */
export function resolveDrafts(
  movements: Movement[],
  portfolio: ActivityDetails[],
  typed: Readonly<Record<string, Typed>>,
  selected: ReadonlySet<string>,
): Map<string, Draft> {
  const events = portfolio
    .filter(
      ({ assetId, activityType }) =>
        assetId && (SHARE_SIGN[activityType] || activityType === "SPLIT"),
    )
    .map((activity) => ({
      assetId: activity.assetId,
      at: time(activity),
      change: (SHARE_SIGN[activity.activityType] ?? 0) * Number(activity.quantity ?? 0),
      ratio: activity.activityType === "SPLIT" ? Number(activity.amount ?? 1) : 1,
    }));

  const drafts = new Map<string, Draft>();
  for (const movement of movements) {
    if (movement.status === "done") continue;
    const at = time(movement.activity);
    const before = events
      .filter((event) => event.assetId === movement.asset?.id && event.at <= at)
      .sort((a, b) => a.at - b.at);
    const held = before.reduce((sum, { change, ratio }) => sum * ratio + change, 0);
    const recent = before.some((event) => at - event.at <= RECENT_TRADE);
    const draft = resolveDraft(movement, typed[movement.id] ?? {}, held, recent);
    drafts.set(movement.id, draft);
    if (
      movement.asset &&
      movement.kind !== "dividend" &&
      !movement.saved.trade &&
      !draft.problem &&
      selected.has(movement.id)
    ) {
      const sign = movement.kind === "purchase" ? 1 : -1;
      events.push({ assetId: movement.asset.id, at, change: sign * draft.shares, ratio: 1 });
    }
  }
  return drafts;
}

interface Charge {
  category: "fee" | "tax";
  label: string;
  amount: string;
}

export interface Leg {
  role: LegRole;
  activityType: "TRANSFER_IN" | "TRANSFER_OUT" | "BUY" | "SELL" | "DIVIDEND";
  /** The money that moves, always after commission and taxes. */
  amount: Cents;
  description: string;
  shares?: number;
  price?: number;
  fee?: Cents;
  tax?: Cents;
  /** What `fee` and `tax` are made of. */
  charges?: Charge[];
}

const LEG_TEXT = {
  dividend: "Dividendo",
  purchase: "Compra de acciones",
  sale: "Venta de acciones",
};

/**
 * The activities a movement needs in the portfolio, in the order they have to be
 * created: Wealthfolio applies the ones with the same time in that order, so the
 * money always arrives before it is spent.
 */
export function buildLegs(movement: Movement, draft: Draft): Leg[] {
  const { kind, amount } = movement;
  const name = movement.asset?.name ?? movement.company;
  const description = `${LEG_TEXT[kind]} de ${name}${movement.suffix}`;
  const charges: Charge[] = [
    { category: "fee" as const, label: "Comisión", cents: draft.fee },
    {
      category: "tax" as const,
      label: kind === "dividend" ? "Retención" : "Impuesto sobre transacciones financieras",
      cents: draft.tax,
    },
    { category: "tax" as const, label: "IVA de la comisión", cents: draft.vat },
  ]
    .filter(({ cents }) => cents > 0)
    .map(({ category, label, cents }) => ({ category, label, amount: fromCents(cents) }));

  const transfer: Leg = {
    role: "transfer",
    activityType: kind === "purchase" ? "TRANSFER_IN" : "TRANSFER_OUT",
    amount,
    description,
  };
  const trade: Leg = {
    role: "trade",
    activityType: TRADE_TYPE[kind],
    amount,
    description,
    shares: draft.shares,
    price: draft.price,
    fee: draft.fee,
    tax: draft.tax + draft.vat,
    charges,
  };
  return kind === "purchase" ? [transfer, trade] : [trade, transfer];
}

export type PortfolioAccount =
  | { status: "ready"; account: Account }
  | { status: "missing" }
  | { status: "ambiguous"; names: string[] };

/** The securities account in euros, tracked by transactions, with BBVA in its name. */
export function findPortfolio(accounts: Account[]): PortfolioAccount {
  const suitable = accounts.filter(
    (account) =>
      !account.isArchived &&
      /\bbbva\b/i.test(account.name) &&
      account.accountType === "SECURITIES" &&
      account.currency === "EUR" &&
      account.trackingMode === "TRANSACTIONS",
  );
  if (suitable.length === 1) return { status: "ready", account: suitable[0] };
  if (suitable.length === 0) return { status: "missing" };
  return { status: "ambiguous", names: suitable.map(({ name }) => name) };
}
