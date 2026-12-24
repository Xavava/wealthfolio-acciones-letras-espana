import type { TradeKind } from "./banks";
import type { Doubt, Draft, Movement, Problem } from "./movements";
import type { Cents } from "./tariff";

export const KIND_LABEL = {
  dividend: "Dividendo",
  purchase: "Compra",
  sale: "Venta",
  custody: "Custodia",
} as const;

export const FIELD_LABEL = {
  dividend: { shares: "Acciones", price: "Dividendo por acción (€)", tax: "Retención (€)" },
  purchase: { shares: "Acciones", price: "Precio (€)", tax: "Impuesto (€)" },
  sale: { shares: "Acciones", price: "Precio (€)", tax: "Impuestos (€)" },
} as const satisfies Record<TradeKind, object>;

type Money = (value: Cents) => string;

/** How the money that moved is made up. */
export function describe(movement: Movement, draft: Draft, money: Money): string {
  const { kind, amount } = movement;
  const parts = [`${money(draft.gross)} ${kind === "dividend" ? "brutos" : "en acciones"}`];
  const sign = kind === "purchase" ? "+" : "−";
  if (draft.tax > 0) {
    const label = kind === "dividend" ? "de retención" : "de impuesto";
    parts.push(`${sign} ${money(draft.tax)} ${label}`);
  }
  parts.push(`${sign} ${money(draft.fee)} de comisión`);
  if (draft.vat > 0) parts.push(`${sign} ${money(draft.vat)} de IVA`);
  return `${parts.join(" ")} = ${money(amount)}`;
}

export function problemText(problem: Problem, movement: Movement, held: string): string {
  switch (problem) {
    case "asset":
      return movement.payer
        ? `En «${movement.company}» no consta una única acción en esa fecha. Registra esta operación a mano en Wealthfolio y vincúlala.`
        : `«${movement.company}» no está en ninguna cartera. Registra esta operación a mano en Wealthfolio y vincúlala; las siguientes ya se reconocerán.`;
    case "portfolio":
      return `Varias carteras comparten esta cuenta. Pon «${movement.bank}» en el nombre de la que corresponde, o quita la cuenta a las demás.`;
    case "shares":
      return "Escribe cuántas acciones fueron.";
    case "price":
      return movement.kind === "dividend"
        ? "Con la tarifa conocida no sale este importe. Escribe el dividendo por acción del justificante."
        : "Escribe el precio por acción.";
    case "tax":
      return "El impuesto tiene que ser 0 o más.";
    case "fee":
      return "Con estas cifras la comisión sale negativa: revisa las acciones, el precio y el impuesto.";
    case "held":
      return `En esa fecha solo constan ${held} acciones en la cartera.`;
  }
}

export function doubtText(doubt: Doubt, movement: Movement): string {
  switch (doubt) {
    case "fee":
      return "La comisión no es la habitual: compruébala con el justificante del banco.";
    case "decimals":
      return movement.kind === "dividend"
        ? "El dividendo por acción no sale redondo: comprueba el número de acciones."
        : "El precio no sale redondo: comprueba el número de acciones.";
    case "recent":
      return "Hubo cambios en estas acciones pocos días antes: comprueba cuántas cobraron.";
  }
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
