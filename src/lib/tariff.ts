/**
 * What BBVA charges for shares, as its receipts of 2024–2026 show it. It is only
 * used to propose figures: what is saved always adds up to the money that moved,
 * and the commission is whatever is left (see `resolveDraft`).
 *
 * Every amount is an integer number of cents.
 */
export type Cents = number;

/** Withheld from a dividend. BBVA rounds half a cent down: 7,125 → 7,12. */
export const withholdingOf = (gross: Cents): Cents => Math.ceil((gross * 19 - 50) / 100);

/** VAT on the commission of a dividend. */
export const vatOf = (fee: Cents): Cents => Math.round((fee * 21) / 100);

/** 0,25 % of the dividend after withholding, at least 2 €. Free for BBVA's own shares. */
export function dividendFeeOf(gross: Cents, ownShares: boolean): Cents {
  if (ownShares) return 0;
  return Math.max(200, Math.round(((gross - withholdingOf(gross)) * 25) / 10_000));
}

/** Tax on buying shares of large Spanish companies. Selling does not pay it. */
export const purchaseTaxOf = (gross: Cents): Cents => Math.round((gross * 2) / 1000);

/** 0,60 %, at least 9 €. Buying BBVA's own shares, the 3 € seen so far; selling them, no cut. */
export function tradeFeeOf(gross: Cents, ownShares: boolean): Cents {
  return ownShares ? 300 : Math.max(900, Math.round((gross * 60) / 10_000));
}

/** The money a dividend leaves in the bank account. */
export function dividendNetOf(gross: Cents, ownShares: boolean): Cents {
  const fee = dividendFeeOf(gross, ownShares);
  return gross - withholdingOf(gross) - fee - vatOf(fee);
}

/** The money a purchase takes from the bank account. */
export const purchaseTotalOf = (gross: Cents, ownShares: boolean): Cents =>
  gross + purchaseTaxOf(gross) + tradeFeeOf(gross, ownShares);

/** The value of `shares` at `price`, as the bank rounds it. */
export const valueOf = (shares: number, price: number): Cents =>
  // The bank's price has at most 6 decimals: this keeps binary noise out of the half cents.
  Math.round(Number((shares * price * 100).toFixed(4)));

const MAX_DECIMALS = 6;

/** The price per share with the fewest decimals that gives `gross`. */
export function pricePerShare(gross: Cents, shares: number): number {
  const exact = gross / 100 / shares;
  for (let decimals = 0; decimals < MAX_DECIMALS; decimals += 1) {
    const price = Number(exact.toFixed(decimals));
    if (valueOf(shares, price) === gross) return price;
  }
  return Number(exact.toFixed(MAX_DECIMALS));
}

export function decimalsOf(price: number): number {
  return (price.toFixed(MAX_DECIMALS).replace(/0+$/, "").split(".")[1] ?? "").length;
}

/**
 * The price per share behind the money that moved, or undefined when no gross
 * amount gives it with this tariff. Rounding may leave two gross amounts one cent
 * apart: the one with the roundest price is the likely one.
 */
function solve(
  amount: Cents,
  shares: number,
  [from, to]: [number, number],
  moneyOf: (gross: Cents) => Cents,
): number | undefined {
  let low = Math.max(1, Math.floor(from));
  let high = Math.ceil(to);
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (moneyOf(middle) < amount) low = middle + 1;
    else high = middle;
  }
  // The money grows with the gross amount except for a cent here and there, where
  // the commission goes up: look at both sides.
  let best: number | undefined;
  for (let gross = Math.max(1, low - 5); gross <= low + 5; gross += 1) {
    if (moneyOf(gross) !== amount) continue;
    const price = pricePerShare(gross, shares);
    if (best === undefined || decimalsOf(price) < decimalsOf(best)) best = price;
  }
  return best;
}

/** The dividend per share, from the money received. */
export function solveDividend(net: Cents, shares: number, ownShares: boolean): number | undefined {
  return solve(net, shares, [net, net * 2 + 1000], (gross) => dividendNetOf(gross, ownShares));
}

/** The price of a purchase, from the money paid. */
export function solvePurchase(
  total: Cents,
  shares: number,
  ownShares: boolean,
): number | undefined {
  return solve(total, shares, [1, total], (gross) => purchaseTotalOf(gross, ownShares));
}
