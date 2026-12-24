import { useCallback, useEffect, useMemo, useState } from "react";
import { QueryKeys, type HostAPI } from "@wealthfolio/addon-sdk";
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
import { Choose } from "../components/Choose";
import { MovementRow } from "../components/MovementRow";
import type { Kind } from "../lib/banks";
import { errorText } from "../lib/describe";
import {
  readBooks,
  readSetup,
  registerMovement,
  saveHidden,
  saveLinks,
  type Books,
  type Setup,
} from "../lib/host";
import {
  buildMovements,
  isReady,
  resolveDrafts,
  type Movement,
  type Typed,
} from "../lib/movements";
import type { Cents } from "../lib/tariff";

export function CarteraPage({ api }: { api: HostAPI }) {
  const { formatAmount } = useAmountFormatting();
  const money = useCallback((value: Cents) => formatAmount(value / 100, "EUR"), [formatAmount]);

  const [setup, setSetup] = useState<Setup>();
  /** Undefined until the user searches. */
  const [books, setBooks] = useState<Books>();
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number }>();
  const [problem, setProblem] = useState<{ title: string; detail: string }>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [kinds, setKinds] = useState<Readonly<Record<string, Kind>>>({});
  const [typed, setTyped] = useState<Readonly<Record<string, Typed>>>({});

  const read = useCallback(
    async (withMovements: boolean) => {
      setReading(true);
      try {
        const nextSetup = await readSetup(api);
        const next = withMovements ? await readBooks(api, nextSetup) : undefined;
        setSetup(nextSetup);
        setBooks(next);
        setKinds({});
        // What needs something typed or chosen is ticked when the user does it.
        const found = next
          ? buildMovements(next.bank, nextSetup.portfolios, next.activities, nextSetup.links)
          : [];
        setSelected(new Set(found.filter(isReady).map(({ id }) => id)));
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

  const movements = useMemo(
    () =>
      setup && books
        ? buildMovements(books.bank, setup.portfolios, books.activities, setup.links, kinds)
        : [],
    [setup, books, kinds],
  );
  const drafts = useMemo(
    () => resolveDrafts(movements, books?.activities ?? [], typed, selected),
    [books, movements, typed, selected],
  );
  const pending = movements.filter(({ status }) => status !== "done");
  const chosen = pending.filter(({ id }) => selected.has(id));
  const busy = reading || progress !== undefined;
  const canRegister =
    !busy && chosen.length > 0 && chosen.every(({ id }) => drafts.get(id)?.problem === undefined);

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

  function changeKind(movement: Movement, kind: Kind) {
    setKinds((previous) => ({ ...previous, [movement.id]: kind }));
    // The figures typed for a dividend are not those of a sale.
    setTyped((previous) => ({ ...previous, [movement.id]: {} }));
    if (!movement.alreadyThere && !movement.unlinkedTransfer) select(movement.id, true);
  }

  /** What was found with the previous accounts is no longer valid. */
  async function link(portfolioId: string, bankId: string) {
    if (!setup) return;
    const links = { ...setup.links, [portfolioId]: bankId };
    if (!bankId) delete links[portfolioId];
    setProblem(undefined);
    setSetup({ ...setup, links });
    setBooks(undefined);
    try {
      await saveLinks(api, links);
    } catch (error) {
      setProblem({ title: "No se ha podido guardar la cuenta", detail: errorText(error) });
    }
  }

  async function hide(hidden: string[]) {
    if (!setup) return;
    setProblem(undefined);
    setSetup({ ...setup, hidden });
    try {
      await saveHidden(api, hidden);
    } catch (error) {
      setProblem({ title: "No se ha podido guardar la lista", detail: errorText(error) });
    }
  }

  /** Oldest first, and stops at the first failure: the later ones build on it. */
  async function register() {
    if (!canRegister) return;
    setProblem(undefined);
    let done = 0;
    try {
      for (const movement of chosen) {
        setProgress({ current: done + 1, total: chosen.length });
        await registerMovement(api, movement, drafts.get(movement.id)!);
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

  const linked = setup !== undefined && Object.keys(setup.links).length > 0;
  const shown = setup?.portfolios.filter(({ id }) => !setup.hidden.includes(id)) ?? [];
  const newest = [...pending].reverse();
  const custody = newest.filter(({ kind }) => kind === "custody");
  const trades = newest.filter(({ kind }) => kind !== "custody");
  const row = (movement: Movement) => (
    <MovementRow
      key={movement.id}
      movement={movement}
      draft={drafts.get(movement.id)!}
      selected={selected.has(movement.id)}
      disabled={busy}
      money={money}
      onSelect={(checked) => select(movement.id, checked)}
      onType={(field, text) => type(movement, field, text)}
      onKind={(kind) => changeKind(movement, kind)}
    />
  );

  return (
    <div className="space-y-4 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold">Acciones</h1>
          <p className="text-sm text-muted-foreground">
            Lleva a tus carteras los dividendos, las compras, las ventas y la custodia que pasan por
            el banco.
          </p>
        </div>
        <Button
          variant="outline"
          className="shrink-0"
          disabled={busy || !linked}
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

      {setup?.portfolios.length === 0 ? (
        <Alert variant="warning">
          <AlertTitle>No encuentro ninguna cartera de valores</AlertTitle>
          <AlertDescription>
            <p>
              Tiene que ser una cuenta de tipo Valores, en EUR y con modo de seguimiento
              Transacciones. Créala o cámbiala en Ajustes → Cuentas.
            </p>
          </AlertDescription>
        </Alert>
      ) : null}

      {setup && linked ? (
        <Card>
          <CardHeader>
            <CardTitle>Movimientos por registrar</CardTitle>
            <CardDescription>
              {!books
                ? "Pulsa «Buscar» para ver si hay movimientos nuevos del banco."
                : movements.length === 0
                  ? "No hay ningún movimiento de acciones."
                  : pending.length === 0
                    ? "No queda ninguno: todo está vinculado con su cartera."
                    : "Las cifras son una propuesta: compruébalas con el justificante del banco."}
            </CardDescription>
          </CardHeader>
          {pending.length > 0 ? (
            <>
              {trades.length > 0 ? (
                <CardContent className="divide-y">{trades.map(row)}</CardContent>
              ) : null}
              {custody.length > 0 ? (
                <CardContent className="space-y-2 border-t pt-4">
                  <h2 className="text-sm font-medium">Gastos de custodia</h2>
                  <p className="text-sm text-muted-foreground">
                    Al registrarlos cuentan en la rentabilidad de la cartera. A cambio, en Gastos
                    dejan de aparecer como gasto y pasan a contar como ahorro.
                  </p>
                  <div className="divide-y">{custody.map(row)}</div>
                </CardContent>
              ) : null}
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

      {setup && setup.portfolios.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Carteras y cuentas</CardTitle>
            <CardDescription>
              Elige en qué cuenta cobra y paga cada cartera. Las que no tengan cuenta no se miran.
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y">
            {shown.map(({ id, name }) => (
              <div key={id} className="flex items-center justify-between gap-4 py-3">
                <span className="text-sm font-medium">{name}</span>
                <div className="flex items-center gap-2">
                  {setup.links[id] ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      aria-label={`Ocultar ${name}`}
                      onClick={() => void hide([...setup.hidden, id])}
                    >
                      Ocultar
                    </Button>
                  )}
                  <Choose
                    label="Cuenta"
                    disabled={busy}
                    value={setup.links[id] ?? ""}
                    options={[
                      ["", "Sin cuenta"],
                      ...setup.banks.map((bank): [string, string] => [bank.id, bank.name]),
                    ]}
                    onChange={(bankId) => void link(id, bankId)}
                  />
                </div>
              </div>
            ))}
          </CardContent>
          {setup.hidden.length > 0 ? (
            <CardFooter className="flex items-center justify-between gap-4 border-t pt-4">
              <p className="text-sm text-muted-foreground">
                {setup.hidden.length === 1
                  ? "Hay 1 cartera oculta."
                  : `Hay ${setup.hidden.length} carteras ocultas.`}
              </p>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void hide([])}>
                Mostrar
              </Button>
            </CardFooter>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
