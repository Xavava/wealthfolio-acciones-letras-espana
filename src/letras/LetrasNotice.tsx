import { Alert, AlertDescription, AlertTitle } from "@wealthfolio/ui";
import type { LetrasSetup } from "./host";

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
