import {
  Alert,
  AlertDescription,
  AlertTitle,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@wealthfolio/ui";
import type { Cents } from "../lib/tariff";
import { letrasText } from "./describe";
import type { LetrasSetup } from "./host";
import { letrasIn, summarize } from "./movements";

/** Why the Letras cannot be registered yet; nothing when there are none and no account. */
export function LetrasNotice({ setup, found }: { setup: LetrasSetup; found: boolean }) {
  const { account, elsewhere } = setup;
  let title: string | undefined;
  let detail = "";
  if (elsewhere.length > 0) {
    title = `Ya hay Letras registradas en ${elsewhere.map((name) => `«${name}»`).join(" y ")}`;
    detail =
      "Elige esa cuenta en «Carteras y cuentas». En otra no se pueden registrar, porque los movimientos quedarían repetidos.";
  } else if (account.status === "unsuitable") {
    title = `La cuenta «${account.account.name}» no sirve para llevar las Letras`;
    detail =
      "Tiene que ser de tipo Valores, en EUR y con modo de seguimiento Transacciones. Cámbiala en Ajustes → Cuentas o elige otra.";
  } else if (account.status === "missing" && found) {
    title = "Falta la cuenta donde llevar las Letras";
    detail =
      "Elígela en «Carteras y cuentas», o créala en Ajustes → Cuentas: tipo Valores, moneda EUR y modo de seguimiento Transacciones.";
  }
  if (!title) return null;
  return (
    <Alert variant="warning">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <p>{detail}</p>
      </AlertDescription>
    </Alert>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div>
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="text-xl font-semibold">{value}</div>
      <div className="text-xs text-muted-foreground">{detail}</div>
    </div>
  );
}

/** What the Letras account adds up to: only what is registered. */
export function LetrasSummary({
  setup,
  money,
}: {
  setup: LetrasSetup;
  money: (value: Cents) => string;
}) {
  if (setup.letrasActivities.length === 0) return null;
  const { bought, returned, interest, fees, since } = summarize(setup.letrasActivities);
  const invested = bought - returned;
  const count = (nominal: Cents) => letrasIn(nominal).toLocaleString("es-ES");
  return (
    <Card>
      <CardHeader>
        <CardTitle>Letras del Tesoro</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4 sm:grid-cols-2">
        <Stat
          label="Tienes ahora"
          value={letrasText(invested)}
          detail={`${money(invested)} · ${count(bought)} compradas, ${count(returned)} devueltas`}
        />
        <Stat
          label={`Ganado desde ${since}`}
          value={money(interest - fees)}
          detail={`${money(interest)} de intereses − ${money(fees)} de comisiones, sin retención`}
        />
      </CardContent>
    </Card>
  );
}
