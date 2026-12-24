import { useCallback, useEffect, useMemo, useState } from "react";
import { QueryKeys, type ActivityDetails, type HostAPI } from "@wealthfolio/addon-sdk";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  useAmountFormatting,
} from "@wealthfolio/ui";
import { MovementRow } from "../components/MovementRow";
import { errorText } from "../lib/describe";
import { readBankActivities, readPortfolio, registerMovement } from "../lib/host";
import {
  buildMovements,
  findPortfolio,
  resolveDrafts,
  type Movement,
  type PortfolioAccount,
  type Typed,
} from "../lib/movements";
import type { Cents } from "../lib/tariff";

interface Loaded {
  account: PortfolioAccount;
  portfolio: ActivityDetails[];
  /** Undefined until the user searches. */
  movements?: Movement[];
}

/** Opening the page only looks for the account: movements are read with «Buscar». */
async function load(api: HostAPI, withMovements: boolean): Promise<Loaded> {
  const account = findPortfolio(await api.accounts.getAll());
  if (account.status !== "ready" || !withMovements) return { account, portfolio: [] };
  const portfolio = await readPortfolio(api, account.account);
  const movements = buildMovements(await readBankActivities(api), portfolio);
  return { account, portfolio, movements };
}

function AccountNotice({ account }: { account: PortfolioAccount }) {
  if (account.status === "ready") return null;
  return (
    <Alert variant="warning">
      <AlertTitle>
        {account.status === "missing"
          ? "No encuentro la cartera de BBVA"
          : "Hay más de una cartera de BBVA"}
      </AlertTitle>
      <AlertDescription>
        <p>
          {account.status === "missing"
            ? "Tiene que ser una cuenta de tipo Valores, en EUR, con modo de seguimiento Transacciones y con «BBVA» en el nombre. Créala o cámbiala en Ajustes → Cuentas."
            : `Solo una puede llevar «BBVA» en el nombre: ${account.names.join(", ")}. Cambia el nombre de las otras en Ajustes → Cuentas.`}
        </p>
      </AlertDescription>
    </Alert>
  );
}

export function CarteraPage({ api }: { api: HostAPI }) {
  const { formatAmount } = useAmountFormatting();
  const money = useCallback((value: Cents) => formatAmount(value / 100, "EUR"), [formatAmount]);

  const [loaded, setLoaded] = useState<Loaded>();
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number }>();
  const [problem, setProblem] = useState<{ title: string; detail: string }>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [typed, setTyped] = useState<Readonly<Record<string, Typed>>>({});

  const read = useCallback(
    async (withMovements: boolean) => {
      setReading(true);
      try {
        const next = await load(api, withMovements);
        setLoaded(next);
        // Purchases and sales are ticked when their shares are typed.
        setSelected(
          new Set(
            (next.movements ?? [])
              .filter(
                (movement) =>
                  movement.status === "partial" ||
                  (movement.status === "pending" &&
                    movement.kind === "dividend" &&
                    movement.asset !== undefined &&
                    !movement.unlinkedTransfer &&
                    !movement.alreadyThere),
              )
              .map(({ id }) => id),
          ),
        );
      } catch (error) {
        setProblem({ title: "No se han podido leer los movimientos", detail: errorText(error) });
      } finally {
        setReading(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void read(false);
  }, [read]);

  const movements = loaded?.movements ?? [];
  const drafts = useMemo(
    () => resolveDrafts(loaded?.movements ?? [], loaded?.portfolio ?? [], typed, selected),
    [loaded, typed, selected],
  );
  const pending = movements.filter(({ status }) => status !== "done");
  const chosen = pending.filter(({ id }) => selected.has(id));
  const account = loaded?.account.status === "ready" ? loaded.account.account : undefined;
  const busy = reading || progress !== undefined;
  const canRegister =
    !busy &&
    account !== undefined &&
    chosen.length > 0 &&
    chosen.every(({ id }) => drafts.get(id)?.problem === undefined);

  function select(id: string, checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function type(movement: Movement, field: keyof Typed, text: string) {
    setTyped((previous) => ({
      ...previous,
      [movement.id]: { ...previous[movement.id], [field]: text },
    }));
    if (!movement.alreadyThere && !movement.unlinkedTransfer) select(movement.id, true);
  }

  /** Oldest first, and stops at the first failure: the later ones build on it. */
  async function register() {
    if (!account || !canRegister) return;
    setProblem(undefined);
    let done = 0;
    try {
      for (const movement of chosen) {
        setProgress({ current: done + 1, total: chosen.length });
        await registerMovement(api, movement, drafts.get(movement.id)!, account);
        done += 1;
      }
      api.toast.success(done === 1 ? "Movimiento registrado." : `${done} movimientos registrados.`);
    } catch (error) {
      setProblem({
        title: `Registrados ${done} de ${chosen.length}: el siguiente ha fallado`,
        detail: `${errorText(error)}. Si quedó a medias, al volver a registrarlo se termina sin repetir nada.`,
      });
    } finally {
      setProgress(undefined);
      api.query.invalidateQueries(QueryKeys.ACTIVITIES);
      await read(true);
    }
  }

  return (
    <div className="space-y-4 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Acciones BBVA</h1>
          <p className="text-sm text-muted-foreground">
            Lleva a la cartera los dividendos, las compras y las ventas que pasan por el banco.
          </p>
        </div>
        <Button
          variant="outline"
          className="shrink-0"
          disabled={busy}
          onClick={() => {
            setProblem(undefined);
            setTyped({});
            void read(true);
          }}
        >
          {reading ? "Buscando…" : "Buscar"}
        </Button>
      </div>

      {problem ? (
        <Alert variant="error">
          <AlertTitle>{problem.title}</AlertTitle>
          <AlertDescription>
            <p>{problem.detail}</p>
          </AlertDescription>
        </Alert>
      ) : null}

      {loaded ? <AccountNotice account={loaded.account} /> : null}

      {account ? (
        <Card>
          <CardHeader>
            <CardTitle>Movimientos por registrar</CardTitle>
            <CardDescription>
              {!loaded?.movements
                ? "Pulsa «Buscar» para ver si hay movimientos nuevos del banco."
                : movements.length === 0
                  ? "No hay ningún movimiento de acciones de BBVA."
                  : pending.length === 0
                    ? "No queda ninguno: todo está vinculado con la cartera."
                    : `Se guardarán en «${account.name}». Las cifras son una propuesta: compruébalas con el justificante del banco.`}
            </CardDescription>
          </CardHeader>
          {pending.length > 0 ? (
            <>
              <CardContent className="divide-y">
                {[...pending].reverse().map((movement) => (
                  <MovementRow
                    key={movement.id}
                    movement={movement}
                    draft={drafts.get(movement.id)!}
                    selected={selected.has(movement.id)}
                    disabled={busy}
                    money={money}
                    onSelect={(checked) => select(movement.id, checked)}
                    onType={(field, text) => type(movement, field, text)}
                  />
                ))}
              </CardContent>
              <CardFooter className="flex items-center justify-between gap-4 border-t pt-4">
                <p className="text-sm text-muted-foreground">
                  Nada se guarda hasta que pulses el botón.
                </p>
                <Button
                  className="shrink-0"
                  disabled={!canRegister}
                  onClick={() => void register()}
                >
                  {progress
                    ? `Registrando ${progress.current} de ${progress.total}…`
                    : `Registrar ${chosen.length}`}
                </Button>
              </CardFooter>
            </>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
