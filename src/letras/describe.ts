import type { Cents } from "../lib/tariff";
import { breakdown, letrasIn, type Movement } from "./movements";

export const KIND_LABEL = {
  purchase: "Compra",
  return: "Devolución",
  interest: "Intereses",
} as const;

export function kindOf(movement: Movement, nominal: Cents): keyof typeof KIND_LABEL {
  if (movement.direction === "out") return "purchase";
  return nominal > 0 ? "return" : "interest";
}

/** "5 Letras", "1 Letra". */
export function letrasText(nominal: Cents): string {
  const count = letrasIn(nominal);
  return `${count.toLocaleString("es-ES")} ${count === 1 ? "Letra" : "Letras"}`;
}

type Money = (value: Cents) => string;

/** The interest and commission of a redemption: ", más 55,79 € de intereses, menos 7,58 € de comisión". */
function extrasText(movement: Movement, nominal: Cents, money: Money): string {
  const { interest, fee } = breakdown(movement, nominal);
  return (
    (interest > 0 ? `, más ${money(interest)} de intereses` : "") +
    (fee > 0 ? `, menos ${money(fee)} de comisión` : "")
  );
}

/** What registering the movement does, in one sentence. */
export function describe(
  movement: Movement,
  nominal: Cents,
  letrasName: string,
  money: Money,
): string {
  const bank = `«${movement.activity.accountName}»`;
  const letras = `«${letrasName}»`;
  const amount = money(movement.amount);
  if (movement.direction === "out") {
    return `Pasa ${amount} de ${bank} a ${letras} y compra ${letrasText(nominal)}.`;
  }
  if (nominal === 0) {
    const { interest, fee } = breakdown(movement, nominal);
    return fee > 0
      ? `Anota ${money(interest)} de intereses, menos ${money(fee)} de comisión, en ${letras} y pasa ${amount} a ${bank}.`
      : `Anota ${amount} de intereses en ${letras} y los pasa a ${bank}.`;
  }
  return `Devuelve ${letrasText(nominal)} (${money(nominal)})${extrasText(movement, nominal, money)}, y pasa ${amount} a ${bank}.`;
}
