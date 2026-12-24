/**
 * What each bank charges for shares. It is only used to propose figures: what is
 * saved always adds up to the money that moved, and the commission is whatever is
 * left (see `resolveDraft`).
 *
 * Every amount is an integer number of cents.
 */
export type Cents = number;

export interface Tariff {
  withholdingOf: (gross: Cents) => Cents;
  /** Commission of a dividend, without VAT. */
  dividendFeeOf: (gross: Cents) => Cents;
  /** Commissions of a purchase and a sale; without them, prices are not proposed nor checked. */
  purchaseFeeOf?: (gross: Cents) => Cents;
  saleFeeOf?: (gross: Cents) => Cents;
}

const atLeast = (minimum: Cents, perTenThousand: number) => (gross: Cents) =>
  Math.max(minimum, Math.round((gross * perTenThousand) / 10_000));

/** BBVA rounds half a cent down: 7,125 → 7,12. */
const spanishWithholding = (gross: Cents): Cents => Math.ceil((gross * 19 - 50) / 100);

/** From its receipts of 2024–2026. */
export const BBVA: Tariff = {
  withholdingOf: spanishWithholding,
  // 0,25 % of what is left after the withholding.
  dividendFeeOf: (gross) => atLeast(200, 25)(gross - spanishWithholding(gross)),
  purchaseFeeOf: atLeast(900, 60),
  saleFeeOf: atLeast(900, 60),
};

/** BBVA's own shares: free dividends, and the 3 € of the purchases seen so far. */
export const BBVA_OWN: Tariff = {
  ...BBVA,
  dividendFeeOf: () => 0,
  purchaseFeeOf: () => 300,
};

/** From the dividends of 2018–2022. Its text gives the price of purchases. */
export const ABANCA: Tariff = {
  withholdingOf: spanishWithholding,
  dividendFeeOf: () => 30,
};

/** Shares kept by the company's own registrar, which pays without commission. */
export const REGISTRAR: Tariff = {
  withholdingOf: spanishWithholding,
  dividendFeeOf: () => 0,
};

/** Uptevia keeps shares of French companies: France withholds 12,8 %. */
export const UPTEVIA: Tariff = {
  withholdingOf: (gross) => Math.round((gross * 128) / 1000),
  dividendFeeOf: () => 0,
};

/** VAT on the commission of a dividend. */
export const vatOf = (fee: Cents): Cents => Math.round((fee * 21) / 100);

const PURCHASE_TAX_START = Date.UTC(2021, 0, 16);

/** Tax on buying shares of large Spanish companies. Selling does not pay it. */
export const purchaseTaxOf = (gross: Cents, at: number): Cents =>
  at < PURCHASE_TAX_START ? 0 : Math.round((gross * 2) / 1000);

/** The money a dividend leaves in the bank account. */
export function dividendNetOf(gross: Cents, tariff: Tariff): Cents {
  const fee = tariff.dividendFeeOf(gross);
  return gross - tariff.withholdingOf(gross) - fee - vatOf(fee);
}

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
 * amount gives it with this tariff. When several do, up to `tolerance` cents off,
 * the one with the roundest price is the likely one.
 */
function solve(
  amount: Cents,
  shares: number,
  [from, to]: [number, number],
  moneyOf: (gross: Cents) => Cents,
  tolerance: Cents,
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
  let best: { price: number; decimals: number; off: number } | undefined;
  for (let gross = Math.max(1, low - 5); gross <= low + 5; gross += 1) {
    const off = Math.abs(moneyOf(gross) - amount);
    if (off > tolerance) continue;
    const price = pricePerShare(gross, shares);
    const decimals = decimalsOf(price);
    if (!best || decimals < best.decimals || (decimals === best.decimals && off < best.off))
      best = { price, decimals, off };
  }
  return best?.price;
}

/** The dividend per share, from the money received. */
export function solveDividend(net: Cents, shares: number, tariff: Tariff): number | undefined {
  // Companies pay round dividends, and the withholding may be rounded another way.
  return solve(net, shares, [net, net * 2 + 1000], (gross) => dividendNetOf(gross, tariff), 1);
}

/** The price of a purchase, from the money paid. */
export function solvePurchase(
  total: Cents,
  shares: number,
  tariff: Tariff,
  at: number,
): number | undefined {
  const { purchaseFeeOf } = tariff;
  if (!purchaseFeeOf) return undefined;
  return solve(
    total,
    shares,
    [1, total],
    (gross) => gross + purchaseTaxOf(gross, at) + purchaseFeeOf(gross),
    0,
  );
}
