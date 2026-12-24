import type { Account, ActivityDetails } from "@wealthfolio/addon-sdk";
import { classify, isOutflow, plainName, type Found, type Kind } from "./banks";
import { parseNumber, parseShares } from "./numbers";
import {
  decimalsOf,
  purchaseTaxOf,
  solveDividend,
  solvePurchase,
  valueOf,
  vatOf,
  type Cents,
} from "./tariff";

export type { Cents };

/** The bank movement each leg belongs to, saved in the leg's own metadata. */
export const MARKER = "carteraValores";

/** The activities created in the portfolio for one bank movement. */
export type LegRole = "transfer" | "trade";

/** A share some portfolio already has or had. */
export interface Asset {
  id: string;
  symbol: string;
  name: string;
}

export interface Movement extends Found {
  id: string;
  activity: ActivityDetails;
  amount: Cents;
  /** Undefined when no portfolio has ever had that company. */
  asset?: Asset;
  /** Where it goes; undefined when the user has to choose. */
  portfolio?: Account;
  /** Text added to tell apart identical movements on the same day ("", " (2)"…). */
  suffix: string;
  status: "pending" | "partial" | "done";
  /** Already a transfer, but not linked to anything. */
  unlinkedTransfer: boolean;
  /** Some portfolio already has the same operation, entered by hand. */
  alreadyThere: boolean;
  /** Legs already saved, by role. */
  saved: Partial<Record<LegRole, ActivityDetails>>;
}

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

const only = <T>(matches: T[]): T | undefined => (matches.length === 1 ? matches[0] : undefined);

/** Banks cut long names short, but not to less than this. */
const CUT_NAME = 8;

/** The share the bank's name stands for; undefined if none, or more than one, fits. */
export function findAsset(company: string, assets: Asset[]): Asset | undefined {
  const wanted = plainName(company);
  return (
    only(assets.filter(({ name, symbol }) => [plainName(name), symbol].includes(wanted))) ??
    only(
      assets.filter(({ name }) =>
        plainName(name).startsWith(wanted.length >= CUT_NAME ? wanted : `${wanted} `),
      ),
    )
  );
}

/** The shares that appear in the portfolios' activities. */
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

const TRADE_TYPE = { dividend: "DIVIDEND", purchase: "BUY", sale: "SELL", custody: "FEE" } as const;
const KINDS = Object.keys(TRADE_TYPE) as Kind[];

/** The accounts operations can go to: securities, in euros, tracked by transactions. */
export function findPortfolios(accounts: Account[]): Account[] {
  return accounts.filter(
    (account) =>
      !account.isArchived &&
      account.accountType === "SECURITIES" &&
      account.currency === "EUR" &&
      account.trackingMode === "TRANSACTIONS",
  );
}

const SHARE_SIGN: Record<string, number> = { BUY: 1, TRANSFER_IN: 1, SELL: -1, TRANSFER_OUT: -1 };
/** Dividends paid in shares. */
const SHARE_DIVIDENDS = ["DIVIDEND_IN_KIND", "DRIP"];

interface ShareEvent {
  accountId: string;
  assetId: string;
  at: number;
  change: number;
  ratio: number;
}

function shareEvents(activities: ActivityDetails[]): ShareEvent[] {
  return activities.flatMap((activity) => {
    const { activityType, accountId, assetId } = activity;
    const sign = SHARE_DIVIDENDS.includes(activity.subtype ?? "") ? 1 : SHARE_SIGN[activityType];
    if (!assetId || (!sign && activityType !== "SPLIT")) return [];
    const change = (sign ?? 0) * Number(activity.quantity ?? 0);
    const ratio = activityType === "SPLIT" ? Number(activity.amount ?? 1) : 1;
    return [{ accountId, assetId, at: time(activity), change, ratio }];
  });
}

/** What happened to a share in a portfolio until a moment, oldest first. */
const eventsUntil = (events: ShareEvent[], accountId: string, assetId: string, at: number) =>
  events
    .filter((one) => one.accountId === accountId && one.assetId === assetId && one.at <= at)
    .sort((a, b) => a.at - b.at);

const sharesAfter = (events: ShareEvent[]) =>
  events.reduce((sum, { change, ratio }) => sum * ratio + change, 0);

/** What the user chose for a movement instead of the proposal. */
export interface Choice {
  portfolioId?: string;
  kind?: Kind;
}

/**
 * The bank movements of shares, oldest first, with what the portfolios already
 * have for each one. A linked movement is done, whoever linked it.
 */
export function buildMovements(
  bankActivities: ActivityDetails[],
  portfolios: Account[],
  activities: ActivityDetails[],
  choices: Readonly<Record<string, Choice>> = {},
): Movement[] {
  const legs = new Map<string, Movement["saved"]>();
  const byHand: ActivityDetails[] = [];
  for (const activity of activities) {
    const marker = readMarker(activity);
    if (marker)
      legs.set(marker.movement, { ...legs.get(marker.movement), [marker.role]: activity });
    else byHand.push(activity);
  }

  const assets = assetsOf(activities);
  const events = shareEvents(activities);
  const names = portfolios.map(({ name }) => name);

  /** Where these shares are kept, when there is only one answer. */
  function propose({ kind, bank, payer }: Found, asset: Asset | undefined, at: number) {
    if (payer) return only(portfolios.filter(({ name }) => name === bank));
    const named = portfolios.filter(({ name }) =>
      ` ${plainName(name)} `.includes(` ${plainName(bank)} `),
    );
    const holding = portfolios.filter(({ id, isActive }) => {
      const before = eventsUntil(events, id, asset?.id ?? "", at);
      // A purchase may go where the share was before, if the account is still in use.
      return kind === "purchase" ? isActive && before.length > 0 : sharesAfter(before) > 0;
    });
    const both = only(named.filter((account) => holding.includes(account)));
    return kind === "purchase"
      ? (only(named) ?? both ?? (named.length === 0 ? only(holding) : undefined))
      : (both ?? only(holding) ?? only(named));
  }

  const repeated = new Map<string, number>();
  const movements: Movement[] = [];
  const sorted = [...bankActivities].sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id));
  for (const activity of sorted) {
    // The bank's text is in the description since Wealthfolio 3.14.0; before, in the note.
    const read =
      classify(activity.activityType, activity.description, names) ??
      classify(activity.activityType, activity.comment, names);
    const amount = toCents(activity.amount);
    if (!read || amount === 0 || activity.currency !== "EUR") continue;

    const saved = legs.get(activity.id) ?? {};
    const savedKind = KINDS.find((kind) => TRADE_TYPE[kind] === saved.trade?.activityType);
    const choice = choices[activity.id] ?? {};
    const found = {
      ...read,
      kind: savedKind ?? (read.payer ? choice.kind : undefined) ?? read.kind,
    };
    const { kind, company } = found;
    const at = time(activity);
    // Wealthfolio refuses two equal activities on the same UTC day, whatever their time.
    const key = [new Date(at).toISOString().slice(0, 10), kind, company, amount].join();
    const position = (repeated.get(key) ?? 0) + 1;
    repeated.set(key, position);

    // What is half done stays in the portfolio where it began.
    const portfolioId = (saved.trade ?? saved.transfer)?.accountId ?? choice.portfolioId;
    let asset = read.payer || kind === "custody" ? undefined : findAsset(company, assets);
    const portfolio = portfolioId
      ? portfolios.find(({ id }) => id === portfolioId)
      : propose(found, asset, at);
    if (read.payer && portfolio) {
      const kept = assets.filter(
        ({ id }) => sharesAfter(eventsUntil(events, portfolio.id, id, at)) > 0,
      );
      asset = assets.find(({ id }) => id === saved.trade?.assetId) ?? only(kept);
    }

    const started = saved.transfer !== undefined || saved.trade !== undefined;
    const complete = !started || (saved.transfer !== undefined && saved.trade !== undefined);
    const linked = isLinked(activity);
    movements.push({
      ...found,
      id: activity.id,
      activity,
      amount,
      asset,
      portfolio,
      suffix: position > 1 ? ` (${position})` : "",
      status: linked && complete ? "done" : started ? "partial" : "pending",
      unlinkedTransfer: !started && !linked && activity.activityType.startsWith("TRANSFER_"),
      alreadyThere:
        !started &&
        byHand.some(
          (other) =>
            (kind === "custody" || (asset !== undefined && other.assetId === asset.id)) &&
            other.activityType === TRADE_TYPE[kind] &&
            toCents(other.amount) === amount &&
            Math.abs(time(other) - at) <= SAME_OPERATION,
        ),
      saved,
    });
  }
  return movements;
}

/** Whether it can be ticked from the start: known by its text and with nothing to type. */
export function isReady(movement: Movement): boolean {
  if (movement.status !== "pending") return movement.status === "partial";
  const { kind, asset, portfolio, payer, unlinkedTransfer, alreadyThere } = movement;
  const complete = kind === "dividend" || (movement.shares && movement.price);
  return Boolean(complete && asset && portfolio && !payer && !unlinkedTransfer && !alreadyThere);
}

/** What the user typed for a movement; what is missing is proposed. */
export interface Typed {
  shares?: string;
  price?: string;
  tax?: string;
}

export type Problem = "asset" | "portfolio" | "shares" | "price" | "tax" | "fee" | "held";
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
  const { kind, amount, tariff } = movement;
  const at = time(movement.activity);
  if (kind === "custody") {
    const fields = { shares: "", price: "", tax: "" };
    const problem = movement.portfolio ? undefined : ("portfolio" as const);
    return {
      fields,
      shares: 0,
      price: 0,
      gross: 0,
      tax: 0,
      fee: amount,
      vat: 0,
      held,
      problem,
      doubts: [],
    };
  }
  const trade = movement.saved.trade;
  if (trade) {
    const shares = Number(trade.quantity);
    const price = Number(trade.unitPrice);
    const fields = { shares: plain(shares, 6), price: plain(price, 6), tax: "" };
    const gross = valueOf(shares, price);
    const base = { fields, shares, price, gross, held, vat: 0, doubts: [] };
    return { ...base, fee: toCents(trade.fee), tax: toCents(trade.tax) };
  }

  const knownShares = movement.shares ?? (kind === "dividend" && held > 0 ? held : undefined);
  const sharesText = typed.shares ?? (knownShares === undefined ? "" : plain(knownShares, 6));
  const shares = parseShares(sharesText);
  const validShares = Number.isInteger(shares) && shares > 0;

  let proposed = movement.price;
  if (validShares && kind === "dividend") proposed ??= solveDividend(amount, shares, tariff);
  if (validShares && kind === "purchase") proposed ??= solvePurchase(amount, shares, tariff, at);
  const priceText = typed.price ?? plain(proposed ?? Number.NaN, 6);
  const price = parseNumber(priceText);
  const validPrice = price > 0;

  const gross = validShares && validPrice ? valueOf(shares, price) : 0;
  const usualTax =
    kind === "dividend"
      ? tariff.withholdingOf(gross)
      : kind === "purchase"
        ? purchaseTaxOf(gross, at)
        : 0;
  const taxText = typed.tax ?? (gross > 0 ? (usualTax / 100).toFixed(2) : "");
  const taxNumber = parseNumber(taxText);
  const tax = Math.round(taxNumber * 100);

  const rest = kind === "purchase" ? amount - gross - tax : gross - tax - amount;
  const fee = kind === "dividend" ? Math.round(rest / 1.21) : rest;
  const vat = rest - fee;

  let problem: Problem | undefined;
  if (!movement.asset) problem = "asset";
  else if (!movement.portfolio) problem = "portfolio";
  else if (!validShares) problem = "shares";
  else if (!validPrice) problem = "price";
  else if (!(taxNumber >= 0)) problem = "tax";
  else if (rest < 0) problem = "fee";
  else if (kind === "sale" && shares > held) problem = "held";

  const doubts: Doubt[] = [];
  if (!problem) {
    const usualFee = {
      dividend: tariff.dividendFeeOf,
      purchase: tariff.purchaseFeeOf,
      sale: tariff.saleFeeOf,
    }[kind]?.(gross);
    if (usualFee !== undefined) {
      const usualRest = kind === "dividend" ? usualFee + vatOf(usualFee) : usualFee;
      if (Math.abs(rest - usualRest) > 1) doubts.push("fee");
    }
    if (decimalsOf(price) > 4) doubts.push("decimals");
    if (kind === "dividend" && tradedRecently && !movement.shares && typed.shares === undefined)
      doubts.push("recent");
  }
  const fields = { shares: sharesText, price: priceText, tax: taxText };
  return { fields, shares, price, gross, tax, fee, vat, held, problem, doubts };
}

/**
 * The figures of every movement, oldest first: a selected purchase counts in the
 * shares of the dividends that come after it.
 */
export function resolveDrafts(
  movements: Movement[],
  activities: ActivityDetails[],
  typed: Readonly<Record<string, Typed>>,
  selected: ReadonlySet<string>,
): Map<string, Draft> {
  const events = shareEvents(activities);
  const drafts = new Map<string, Draft>();
  for (const movement of movements) {
    if (movement.status === "done") continue;
    const at = time(movement.activity);
    const accountId = movement.portfolio?.id ?? "";
    const assetId = movement.asset?.id ?? "";
    const before = eventsUntil(events, accountId, assetId, at);
    const held = sharesAfter(before);
    const recent = before.some((event) => at - event.at <= RECENT_TRADE);
    const draft = resolveDraft(movement, typed[movement.id] ?? {}, held, recent);
    drafts.set(movement.id, draft);
    if (
      (movement.kind === "purchase" || movement.kind === "sale") &&
      !movement.saved.trade &&
      !draft.problem &&
      selected.has(movement.id)
    ) {
      const sign = movement.kind === "purchase" ? 1 : -1;
      events.push({ accountId, assetId, at, change: sign * draft.shares, ratio: 1 });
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
  activityType: "TRANSFER_IN" | "TRANSFER_OUT" | "BUY" | "SELL" | "DIVIDEND" | "FEE";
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
  custody: "Gastos de custodia",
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
    activityType: isOutflow(kind) ? "TRANSFER_IN" : "TRANSFER_OUT",
    amount,
    description,
  };
  const figures = {
    shares: draft.shares,
    price: draft.price,
    fee: draft.fee,
    tax: draft.tax + draft.vat,
    charges,
  };
  // A commission of its own is only an amount: it has no shares, price or lines.
  const trade: Leg = {
    role: "trade",
    activityType: TRADE_TYPE[kind],
    amount,
    description,
    ...(kind === "custody" ? {} : figures),
  };
  return isOutflow(kind) ? [transfer, trade] : [trade, transfer];
}
