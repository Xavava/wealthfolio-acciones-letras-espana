import { Badge, Checkbox, Input, useDateFormatting } from "@wealthfolio/ui";
import type { Cents } from "../lib/tariff";
import { KIND_LABEL, describe, kindOf } from "./describe";
import { isValidNominal, letrasIn, type Movement } from "./movements";

interface LetrasRowProps {
  movement: Movement;
  nominal: Cents;
  letrasName: string;
  typed: string | undefined;
  selected: boolean;
  disabled: boolean;
  invalid: boolean;
  oversold: boolean;
  money: (value: Cents) => string;
  onSelect: (checked: boolean) => void;
  onType: (text: string) => void;
}

const KIND_VARIANT = {
  purchase: "info-subtle",
  return: "warning-subtle",
  interest: "success-subtle",
} as const;

export function LetrasRow({
  movement,
  nominal,
  letrasName,
  typed,
  selected,
  disabled,
  invalid,
  oversold,
  money,
  onSelect,
  onType,
}: LetrasRowProps) {
  const { formatDate } = useDateFormatting();
  const valid = isValidNominal(nominal, movement.amount);
  const kind = kindOf(movement, valid ? nominal : movement.nominal);
  const date = formatDate(movement.activity.date);

  const sentence = valid
    ? describe(movement, nominal, letrasName, money)
    : "Escribe cuántas Letras se devolvieron.";

  let warning: string | undefined;
  if (movement.status === "partial")
    warning = "Quedó a medias: al registrarlo se añade solo lo que falta.";
  else if (movement.foreignTransfer)
    warning = "Ya es una transferencia. Márcalo solo si no está vinculada con otra cuenta.";
  if (invalid)
    warning =
      "Tienen que ser Letras enteras de 1.000 € y no valer más que lo recibido, o 0 si todo son intereses.";
  else if (oversold)
    warning = "En esa fecha no constan tantas Letras. Marca también su compra o corrige el número.";

  return (
    <div className="flex items-start gap-3 py-3">
      <div className="w-4 shrink-0 pt-0.5">
        <Checkbox
          checked={selected}
          disabled={disabled}
          aria-label={`${KIND_LABEL[kind]} del ${date}`}
          onCheckedChange={(checked) => onSelect(checked === true)}
        />
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={KIND_VARIANT[kind]}>{KIND_LABEL[kind]}</Badge>
          <span className="text-sm text-muted-foreground">{date}</span>
        </div>
        <p className="text-sm">{sentence}</p>
        {movement.nominalEditable ? (
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            Letras devueltas
            <Input
              type="number"
              min={0}
              step={1}
              className="h-8 w-28"
              disabled={disabled}
              value={typed ?? String(letrasIn(movement.nominal))}
              onChange={(event) => onType(event.target.value)}
            />
          </label>
        ) : null}
        {warning && (selected || movement.foreignTransfer) ? (
          <p className="text-sm text-warning">{warning}</p>
        ) : null}
      </div>
      <div className="shrink-0 text-sm font-medium">
        {movement.direction === "out" ? "−" : "+"}
        {money(movement.amount)}
      </div>
    </div>
  );
}
