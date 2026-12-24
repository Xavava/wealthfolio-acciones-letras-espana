/** Reads "3,576", "3.576" and "1.234,5". Empty or not a number: NaN. */
export function parseNumber(text: string): number {
  const clean = text.trim();
  if (clean === "") return Number.NaN;
  return Number(clean.includes(",") ? clean.replace(/\./g, "").replace(",", ".") : clean);
}

/** Shares are whole, so in "2.500" the dot can only separate thousands. */
export function parseShares(text: string): number {
  const clean = text.trim();
  return parseNumber(/^\d{1,3}(\.\d{3})+$/.test(clean) ? clean.replace(/\./g, "") : clean);
}
