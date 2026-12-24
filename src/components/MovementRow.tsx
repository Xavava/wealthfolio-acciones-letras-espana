import { Badge, Checkbox, Input, useDateFormatting } from "@wealthfolio/ui";
import { isOutflow } from "../lib/banks";
import { FIELD_LABEL, KIND_LABEL, describe, doubtText, problemText } from "../lib/describe";
import type { Account } from "@wealthfolio/addon-sdk";
import type { Choice, Draft, Movement, Typed } from "../lib/movements";
import type { Cents } from "../lib/tariff";

interface MovementRowProps {
  movement: Movement;
  draft: Draft;
  portfolios: Account[];
  selected: boolean;
  disabled: boolean;
  money: (value: Cents) => string;
  onSelect: (checked: boolean) => void;
  onType: (field: keyof Typed, text: string) => void;
  onChoose: (choice: Choice) => void;
}

const KIND_VARIANT = {
  dividend: "success-subtle",
  purchase: "info-subtle",
  sale: "warning-subtle",
  custody: "secondary",
} as const;

/** A native list: simple and easy to use with the keyboard inside the add-on's frame. */
function Choose({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: [value: string, text: string][];
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-muted-foreground">
      {label}
      <select
        className="border-input bg-background flex h-9 rounded-md border px-3 py-1 text-sm disabled:opacity-50"
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

export function MovementRow({
  movement,
  draft,
  portfolios,
  selected,
  disabled,
  money,
  onSelect,
  onType,
  onChoose,
}: MovementRowProps) {
  const { formatDate } = useDateFormatting();
  const { kind, asset, portfolio, payer } = movement;
  const date = formatDate(movement.activity.date);
  const name = asset?.name ?? movement.company;
  const editable = asset !== undefined && movement.saved.trade === undefined;
  const custody = kind === "custody";
  const movable = (custody || asset !== undefined) && movement.status === "pending";

  const warnings: string[] = [];
  if (movement.status === "partial")
    warnings.push("Quedó a medias: al registrarlo se añade solo lo que falta.");
  if (movement.alreadyThere)
    warnings.push(
      "En la cartera ya hay una operación igual. No la registres otra vez: vincula solo la transferencia desde Wealthfolio.",
    );
  if (movement.unlinkedTransfer)
    warnings.push(
      "Ya es una transferencia sin vincular. Márcala si su pareja no está en la cartera.",
    );
  if (draft.problem)
    warnings.push(problemText(draft.problem, movement, draft.held.toLocaleString("es-ES")));
  for (const doubt of draft.doubts) warnings.push(doubtText(doubt, movement));

  return (
    <div className="flex items-start gap-3 py-3">
      <div className="w-4 shrink-0 pt-0.5">
        <Checkbox
          checked={selected}
          disabled={disabled || (!custody && !asset)}
          aria-label={`${KIND_LABEL[kind]} de ${name} del ${date}`}
          onCheckedChange={(checked) => onSelect(checked === true)}
        />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={KIND_VARIANT[kind]}>{KIND_LABEL[kind]}</Badge>
          <span className="text-sm font-medium">{name}</span>
          <span className="text-sm text-muted-foreground">
            {date} · {movement.activity.accountName}
          </span>
        </div>
        {movable && (payer || portfolios.length > 1) ? (
          <div className="flex flex-wrap items-center gap-4">
            {payer ? (
              <Choose
                label="Es"
                disabled={disabled}
                value={kind}
                options={[
                  ["dividend", "Un dividendo"],
                  ["sale", "Una venta"],
                ]}
                onChange={(value) => onChoose({ kind: value as Movement["kind"] })}
              />
            ) : (
              <Choose
                label="Cartera"
                disabled={disabled}
                value={portfolio?.id ?? ""}
                options={[
                  ...(portfolio ? [] : [["", "Elige una"] as [string, string]]),
                  ...portfolios.map(({ id, name }): [string, string] => [id, name]),
                ]}
                onChange={(portfolioId) => onChoose({ portfolioId })}
              />
            )}
          </div>
        ) : null}
        {editable && kind !== "custody" ? (
          <div className="flex flex-wrap items-center gap-4">
            {(["shares", "price", "tax"] as const).map((field) => (
              <label key={field} className="flex items-center gap-2 text-sm text-muted-foreground">
                {FIELD_LABEL[kind][field]}
                <Input
                  type="text"
                  inputMode="decimal"
                  className="h-8 w-28"
                  disabled={disabled}
                  value={
                    field === "shares" ? draft.fields.shares : draft.fields[field].replace(".", ",")
                  }
                  onChange={(event) => onType(field, event.target.value)}
                />
              </label>
            ))}
          </div>
        ) : null}
        {custody || draft.problem ? null : (
          <p className="text-sm">{describe(movement, draft, money)}</p>
        )}
        {warnings.map((warning) => (
          <p key={warning} className="text-sm text-warning">
            {warning}
          </p>
        ))}
      </div>
      <div className="shrink-0 text-sm font-medium">
        {isOutflow(kind) ? "−" : "+"}
        {money(movement.amount)}
      </div>
    </div>
  );
}
