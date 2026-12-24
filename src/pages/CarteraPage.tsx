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
import { ChevronDown, ChevronUp } from "lucide-react";
import { LetrasNotice, LetrasSummary } from "../letras/LetrasParts";
import { LetrasRow } from "../letras/LetrasRow";
import {
  readBankActivities,
  readLetrasSetup,
  registerLetras,
  saveAccount,
  type LetrasSetup,
} from "../letras/host";
import {
  LETRA_VALUE,
  buildMovements as buildLetras,
  findOversold,
  isValidNominal,
  type Movement as LetrasMovement,
} from "../letras/movements";
import { Choose } from "../components/Choose";
import { MovementRow } from "../components/MovementRow";
import type { Kind } from "../lib/banks";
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
import { errorText } from "../lib/wealthfolio";

const accountOf = ({ account }: LetrasSetup) =>
  account.status === "ready" ? account.account : undefined;

/** Never in an account while another one already has them: it would repeat it all. */
const canKeepLetras = (letras: LetrasSetup): boolean =>
  accountOf(letras) !== undefined && letras.elsewhere.length === 0;

export function CarteraPage({ api }: { api: HostAPI }) {
  const { formatAmount } = useAmountFormatting();
  const money = useCallback((value: Cents) => formatAmount(value / 100, "EUR"), [formatAmount]);

  const [setup, setSetup] = useState<Setup>();
  /** Undefined until the user searches. */
  const [books, setBooks] = useState<Books>();
  const [letras, setLetras] = useState<LetrasSetup>();
  const [letrasMovements, setLetrasMovements] = useState<LetrasMovement[]>([]);
  /** The list of accounts. It starts open only when one is still to be chosen. */
  const [showAccounts, setShowAccounts] = useState<boolean>();
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number }>();
  const [problem, setProblem] = useState<{ title: string; detail: string }>();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [kinds, setKinds] = useState<Readonly<Record<string, Kind>>>({});
  const [typed, setTyped] = useState<Readonly<Record<string, Typed>>>({});
  /** The number of Letras given back the user typed, by movement. */
  const [typedLetras, setTypedLetras] = useState<Readonly<Record<string, string>>>({});

  const read = useCallback(
    async (withMovements: boolean) => {
      setReading(true);
      try {
        const nextLetras = await readLetrasSetup(api);
        const nextSetup = await readSetup(api, accountOf(nextLetras)?.id);
        const [next, letrasBank] = withMovements
          ? await Promise.all([readBooks(api, nextSetup), readBankActivities(api)])
          : [undefined, []];
        const foundLetras = buildLetras(letrasBank, nextLetras.letrasActivities);
        setLetras(nextLetras);
        setLetrasMovements(foundLetras);
        setSetup(nextSetup);
        setBooks(next);
        const missing =
          !canKeepLetras(nextLetras) ||
          nextSetup.portfolios.some(
            ({ id }) => !nextSetup.links[id] && !nextSetup.hidden.includes(id),
          );
        setShowAccounts((previous) => previous ?? missing);
        setKinds({});
        // What needs something typed or chosen is ticked when the user does it.
        const found = next
          ? buildMovements(next.bank, nextSetup.portfolios, next.activities, nextSetup.links)
          : [];
        const readyLetras = canKeepLetras(nextLetras)
          ? foundLetras.filter((one) => one.status !== "registered" && !one.foreignTransfer)
          : [];
        setSelected(new Set([...found.filter(isReady), ...readyLetras].map(({ id }) => id)));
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

  const nominalOf = useCallback(
    (movement: LetrasMovement): Cents => {
      const text = movement.nominalEditable ? typedLetras[movement.id] : undefined;
      if (text === undefined) return movement.nominal;
      return text.trim() === "" ? Number.NaN : Math.round(Number(text) * LETRA_VALUE);
    },
    [typedLetras],
  );
  const letrasAccount = letras && accountOf(letras);
  const letrasReady = letras !== undefined && canKeepLetras(letras);
  const pendingLetras = letrasMovements.filter(({ status }) => status !== "registered");
  const chosenLetras = pendingLetras.filter(({ id }) => selected.has(id));
  const oversold = useMemo(
    () =>
      findOversold(
        letrasMovements,
        letras?.letrasActivities ?? [],
        selected,
        (movement) => nominalOf(movement) || 0,
      ),
    [letrasMovements, letras, selected, nominalOf],
  );
  const isInvalid = (movement: LetrasMovement) =>
    selected.has(movement.id) && !isValidNominal(nominalOf(movement), movement.amount);

  const total = chosen.length + chosenLetras.length;
  const busy = reading || progress !== undefined;
  const canRegister =
    !busy &&
    total > 0 &&
    chosen.every(({ id }) => drafts.get(id)?.problem === undefined) &&
    (chosenLetras.length === 0 || (letrasReady && oversold.size === 0)) &&
    !chosenLetras.some(isInvalid);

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
    setLetrasMovements([]);
    setSelected(new Set());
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

  async function chooseLetras(id: string) {
    if (busy || !id) return;
    setProblem(undefined);
    setTypedLetras({});
    try {
      await saveAccount(api, id);
    } catch (error) {
      setProblem({ title: "No se ha podido guardar la cuenta", detail: errorText(error) });
      return;
    }
    await read(false);
  }

  /** Oldest first, and stops at the first failure: the later ones build on it. */
  async function register() {
    if (!canRegister) return;
    setProblem(undefined);
    const steps = [
      ...chosen.map((one) => () => registerMovement(api, one, drafts.get(one.id)!)),
      ...chosenLetras.map((one) => () => registerLetras(api, one, nominalOf(one), letrasAccount!)),
    ];
    let done = 0;
    try {
      for (const step of steps) {
        setProgress({ current: done + 1, total });
        await step();
        done += 1;
      }
      api.toast.success(done === 1 ? "Movimiento registrado." : `${done} movimientos registrados.`);
    } catch (error) {
      setProblem({
        title: `Registrados ${done} de ${total}: el siguiente ha fallado`,
        detail: `${errorText(error)}. Si quedó a medias, al volver a registrarlo se termina sin repetir nada.`,
      });
    } finally {
      setProgress(undefined);
      api.query.invalidateQueries(QueryKeys.ACTIVITIES);
      await read(true);
    }
  }

  const ready =
    setup !== undefined && (Object.keys(setup.links).length > 0 || letrasAccount !== undefined);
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
          <h1 className="text-xl font-semibold">Acciones y Letras</h1>
          <p className="text-sm text-muted-foreground">
            Lleva a tus carteras lo que pasa por el banco: dividendos, compras, ventas y custodia de
            acciones, y las Letras del Tesoro.
          </p>
        </div>
        <Button
          variant="outline"
          className="shrink-0"
          disabled={busy || !ready}
          onClick={() => {
            setProblem(undefined);
            setTyped({});
            setTypedLetras({});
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

      {letras?.options.length === 0 ? (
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

      {letras ? <LetrasNotice setup={letras} found={pendingLetras.length > 0} /> : null}

      {setup && ready ? (
        <Card>
          <CardHeader>
            <CardTitle>Movimientos por registrar</CardTitle>
            <CardDescription>
              {!books
                ? "Pulsa «Buscar» para ver si hay movimientos nuevos del banco."
                : movements.length + letrasMovements.length === 0
                  ? "No hay ningún movimiento de acciones ni de Letras."
                  : pending.length + pendingLetras.length === 0
                    ? "No queda ninguno: todo está vinculado con su cartera."
                    : "Las cifras son una propuesta: compruébalas con el justificante del banco."}
            </CardDescription>
          </CardHeader>
          {pending.length + pendingLetras.length > 0 ? (
            <>
              {trades.length > 0 ? (
                <CardContent className="space-y-2 border-t pt-4">
                  <h2 className="text-sm font-medium">Acciones</h2>
                  <div className="divide-y">{trades.map(row)}</div>
                </CardContent>
              ) : null}
              {pendingLetras.length > 0 ? (
                <CardContent className="space-y-2 border-t pt-4">
                  <h2 className="text-sm font-medium">Letras del Tesoro</h2>
                  <div className="divide-y">
                    {[...pendingLetras].reverse().map((movement) => (
                      <LetrasRow
                        key={movement.id}
                        movement={movement}
                        nominal={nominalOf(movement)}
                        letrasName={letrasAccount?.name ?? "Letras del Tesoro"}
                        typed={typedLetras[movement.id]}
                        selected={selected.has(movement.id)}
                        disabled={busy || !letrasReady}
                        invalid={isInvalid(movement)}
                        oversold={oversold.has(movement.id)}
                        money={money}
                        onSelect={(checked) => select(movement.id, checked)}
                        onType={(text) =>
                          setTypedLetras((previous) => ({ ...previous, [movement.id]: text }))
                        }
                      />
                    ))}
                  </div>
                </CardContent>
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
                    : `Registrar ${total}`}
                </Button>
              </CardFooter>
            </>
          ) : null}
        </Card>
      ) : null}

      {letras ? <LetrasSummary setup={letras} money={money} /> : null}

      {setup && letras && letras.options.length > 0 ? (
        <Card>
          <CardHeader>
            <button
              type="button"
              className="flex w-full items-center justify-between gap-4 text-left"
              aria-expanded={showAccounts}
              onClick={() => setShowAccounts(!showAccounts)}
            >
              <CardTitle>Carteras y cuentas</CardTitle>
              {showAccounts ? (
                <ChevronUp className="h-4 w-4 shrink-0" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0" />
              )}
            </button>
            {showAccounts ? (
              <CardDescription>
                Elige en qué cuenta cobra y paga cada cartera de acciones, y en cuál se guardan las
                Letras. Las carteras que no tengan cuenta no se miran.
              </CardDescription>
            ) : null}
          </CardHeader>
          {showAccounts ? (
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
              <div className="flex items-center justify-between gap-4 py-3">
                <span className="text-sm font-medium">Letras del Tesoro</span>
                <Choose
                  label="Se guardan en"
                  disabled={busy}
                  value={letrasAccount?.id ?? ""}
                  options={[
                    ...(letrasAccount ? [] : [["", "Elige una cuenta"] as [string, string]]),
                    // A portfolio with its bank account is one of shares.
                    ...letras.options
                      .filter(({ id }) => !setup.links[id])
                      .map(({ id, name }): [string, string] => [id, name]),
                  ]}
                  onChange={(id) => void chooseLetras(id)}
                />
              </div>
            </CardContent>
          ) : null}
          {showAccounts && setup.hidden.length > 0 ? (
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
