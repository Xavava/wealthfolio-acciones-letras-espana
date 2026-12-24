import { parseNumber, parseShares } from "./numbers";
import { ABANCA, BBVA, BBVA_OWN, REGISTRAR, UPTEVIA, type Tariff } from "./tariff";

export type TradeKind = "dividend" | "purchase" | "sale";
/** Custody is what the bank charges for keeping the shares. */
export type Kind = TradeKind | "custody";

/** Money that leaves the bank account. */
export const isOutflow = (kind: Kind): boolean => kind === "purchase" || kind === "custody";

/** What the bank's text says about a movement of shares. */
export interface Found {
  kind: Kind;
  /** The company as the bank writes it: "BANCO DE SABADELL". */
  company: string;
  /** The portfolio of these shares usually has this in its name. */
  bank: string;
  tariff: Tariff;
  /** Some banks also write the shares and the price. */
  shares?: number;
  price?: number;
  /** Known only by who pays, so it may be a dividend or a sale. */
  payer?: boolean;
}

export const OUT_TYPES = ["WITHDRAWAL", "TRANSFER_OUT"];
/** Banks' charges may arrive as commissions. */
const CHARGE_TYPES = [...OUT_TYPES, "FEE"];
export const IN_TYPES = ["DEPOSIT", "TRANSFER_IN"];
export const BANK_TYPES = [...CHARGE_TYPES, ...IN_TYPES];

/** What to search for to get every text `classify` understands; payers go by name. */
export const KEYWORDS = ["VALORES - ", "DIVIDENDOS ", " EUR ("];

/** "Telefónica, S.A." → "TELEFONICA"; "Banco de Sabadell" → "BANCO SABADELL". */
export function plainName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[,\s]+S\.?\s?A\.?$/, "")
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/ DE(?= )/g, "")
    .trim();
}

/**
 * "VALORES - ABONO DE DIVIDENDOS // DIVIDENDOS RECIBIDOS // 12345678-A.ENDESA".
 * The custody fee, twice a year, names no company:
 * "VALORES - ADMINISTRACION DE DEPOSITOS // OTROS // 0182…".
 */
function readBbva(text: string): Found | undefined {
  if (/VALORES - ADMINISTRACION DE DEP/i.test(text))
    return { kind: "custody", company: "BBVA", bank: "BBVA", tariff: BBVA };
  const company = /\d-[A-Z]\.\s*([^/|·]*[^/|·\s])\s*$/i.exec(text)?.[1];
  if (!company) return undefined;
  const kind = /VALORES - CARGO POR COMPRA DE T/i.test(text)
    ? "purchase"
    : /VALORES - ABONO DE DIVIDENDO/i.test(text)
      ? "dividend"
      : /VALORES - ABONO POR VENTA DE T/i.test(text)
        ? "sale"
        : undefined;
  const tariff = plainName(company) === "BBVA" ? BBVA_OWN : BBVA;
  return kind && { kind, company, bank: "BBVA", tariff };
}

/**
 * "DIVIDENDOS 1.200 BANCO SABADELL (ES0113860A34)" and
 * "COMPRA 30 TELEFONICA A 2,345 EUR (ES0178430E18)", sometimes cut short.
 */
function readAbanca(text: string): Found | undefined {
  const base = { bank: "ABANCA", tariff: ABANCA };
  const dividend = /\bDIVIDENDOS ([\d.]+) (.+?) \([A-Z]{2}[A-Z0-9]/.exec(text);
  if (dividend)
    return {
      ...base,
      kind: "dividend",
      company: dividend[2],
      shares: parseShares(dividend[1]),
    };
  const trade = /\b(COMPRA|VENTA) ([\d.]+) (.+?) A ([\d.,]+) EUR \([A-Z]{2}[A-Z0-9]/.exec(text);
  if (!trade) return undefined;
  return {
    ...base,
    kind: trade[1] === "COMPRA" ? "purchase" : "sale",
    company: trade[3],
    shares: parseShares(trade[2]),
    price: parseNumber(trade[4]),
  };
}

/** "UPTEVIA · ABONO POR TRANSFERENCIA…": who pays is called like one of the portfolios. */
function readPayer(text: string, portfolios: string[]): Found | undefined {
  const payer = plainName(/^([^·]+) · /.exec(text)?.[1] ?? "");
  const name = payer && portfolios.find((candidate) => plainName(candidate) === payer);
  if (!name) return undefined;
  const tariff = payer === "UPTEVIA" ? UPTEVIA : REGISTRAR;
  return { kind: "dividend", company: name, bank: name, tariff, payer: true };
}

/** Tells what a bank movement is from the bank's text; undefined if it is not of shares. */
export function classify(
  activityType: string,
  bankText: string | null | undefined,
  portfolios: string[],
): Found | undefined {
  const text = bankText ?? "";
  const found = readBbva(text) ?? readAbanca(text) ?? readPayer(text, portfolios);
  if (!found) return undefined;
  const types =
    found.kind === "custody" ? CHARGE_TYPES : found.kind === "purchase" ? OUT_TYPES : IN_TYPES;
  return types.includes(activityType) ? found : undefined;
}
