import { describe as group, expect, it } from "vitest";
import {
  ASSETS,
  BANK,
  FakeHost,
  OLD,
  PORTFOLIO,
  UPTEVIA,
  account,
  bank,
  holding,
} from "../test/fakeHost";
import { classify, type Kind } from "./banks";
import { describe as sentence } from "./describe";
import { readBooks, readSetup, registerMovement, saveHidden, saveLinks } from "./host";
import {
  buildMovements,
  findAsset,
  findPortfolios,
  isReady,
  resolveDrafts,
  type Movement,
  type Typed,
} from "./movements";
import { parseNumber, parseShares } from "./numbers";
import * as tariffs from "./tariff";
import {
  dividendNetOf,
  pricePerShare,
  purchaseTaxOf,
  solveDividend,
  solvePurchase,
  valueOf,
} from "./tariff";

const { BBVA, BBVA_OWN } = tariffs;
const DIVIDEND = "VALORES - ABONO DE DIVIDENDOS // DIVIDENDOS RECIBIDOS // 12345678-A.ENDESA";
const OWN =
  "VALORES - ABONO DE DIVIDENDO DE ACCIONES BBVA // DIVIDENDOS RECIBIDOS // 12345678-A.BBVA";
const PURCHASE =
  "VALORES - CARGO POR COMPRA DE TITULOS // COMPRA DE VALORES // 12345678-A.TELEFONICA";
const SALE = "VALORES - ABONO POR VENTA DE TITULOS // OTROS // 12345678-A.BBVA";

const START = [
  holding("h1", "TRANSFER_IN", "2025-01-01T10:00:00Z", 100, ASSETS.bbva),
  holding("h2", "BUY", "2025-01-01T10:00:00Z", 40, ASSETS.endesa),
  holding("h3", "BUY", "2025-01-01T10:00:00Z", 200, ASSETS.telefonica),
];

// 40 × 0,50 = 20,00 − 3,80 − 2,00 − 0,42
const dividend = bank("div", "DEPOSIT", "2025-03-10T23:30:00Z", "13.78", DIVIDEND);
// 100 × 0,41 = 41,00 − 7,79
const own = bank("propio", "DEPOSIT", "2025-04-10T23:30:00Z", "33.21", OWN);
// 60 × 4,025 = 241,50 + 0,48 + 9,00
const purchase = bank("compra", "WITHDRAWAL", "2025-05-05T08:00:00Z", "250.98", PURCHASE);
// 30 × 12,50 = 375,00 − 9,00
const sale = bank("venta", "DEPOSIT", "2025-06-05T08:00:00Z", "366", SALE);

const CUSTODY = "VALORES - ADMINISTRACION DE DEPOSITOS // OTROS // 0182000000000000";
const custody = bank("custodia", "FEE", "2025-06-30T00:00:00Z", "29.04", CUSTODY);

type Kinds = Record<string, Kind>;

async function load(
  host: FakeHost,
  typed: Record<string, Typed> = {},
  selected?: string[],
  kinds: Kinds = {},
) {
  const setup = await readSetup(host);
  const { activities, bank: found } = await readBooks(host, setup);
  const movements = buildMovements(found, setup.portfolios, activities, setup.links, kinds);
  const chosen = new Set(selected ?? movements.map(({ id }) => id));
  const drafts = resolveDrafts(movements, activities, typed, chosen);
  return { movements, drafts };
}

async function registerAll(host: FakeHost, typed: Record<string, Typed> = {}, kinds: Kinds = {}) {
  const { movements, drafts } = await load(host, typed, undefined, kinds);
  for (const movement of movements.filter(({ status }) => status !== "done"))
    await registerMovement(host, movement, drafts.get(movement.id)!);
}

const created = (host: FakeHost, type: string) =>
  host.stored.filter(({ id, activityType }) => id.startsWith("nuevo") && activityType === type);

const TYPED = {
  compra: { shares: "60" },
  venta: { shares: "30", price: "12,5" },
};

group("tarifa", () => {
  it("redondea hacia abajo el medio céntimo de la retención", () => {
    expect(BBVA.withholdingOf(3750)).toBe(712);
    expect(BBVA.withholdingOf(1250)).toBe(237);
    expect(BBVA.withholdingOf(2710)).toBe(515);
  });

  it("cobra el mínimo, y el porcentaje a partir de 800 € tras la retención", () => {
    expect(dividendNetOf(3750, BBVA)).toBe(2796);
    expect(dividendNetOf(125_000, BBVA)).toBe(100_944);
    expect(dividendNetOf(10_000, BBVA_OWN)).toBe(8100);
  });

  it("vuelve siempre del neto a un dividendo que da ese neto, céntimo arriba o abajo", () => {
    const wrong: number[] = [];
    for (const tariff of [BBVA, BBVA_OWN, tariffs.ABANCA, tariffs.UPTEVIA]) {
      for (let gross = 300; gross < 400_000; gross += 7) {
        const net = dividendNetOf(gross, tariff);
        const price = solveDividend(net, 100, tariff);
        const off = dividendNetOf(valueOf(100, price ?? 0), tariff) - net;
        if (Math.abs(off) > 1) wrong.push(gross);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("vuelve siempre del total a un precio que da ese total, con impuesto o sin él", () => {
    const wrong: number[] = [];
    for (const tariff of [BBVA, BBVA_OWN]) {
      for (const at of [Date.UTC(2020, 5, 1), Date.UTC(2025, 5, 1)]) {
        const totalOf = (gross: number) =>
          gross + purchaseTaxOf(gross, at) + tariff.purchaseFeeOf!(gross);
        for (let gross = 300; gross < 400_000; gross += 11) {
          const price = solvePurchase(totalOf(gross), 50, tariff, at);
          if (totalOf(valueOf(50, price ?? 0)) !== totalOf(gross)) wrong.push(gross);
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it("no inventa un precio cuando la tarifa no puede dar ese importe", () => {
    expect(solvePurchase(500, 10, BBVA, Date.UTC(2025, 5, 1))).toBeUndefined();
  });

  it("elige el precio con menos decimales", () => {
    expect(pricePerShare(24_150, 60)).toBe(4.025);
    expect(pricePerShare(10_000, 3)).toBe(33.333);
  });
});

group("reconocer", () => {
  const read = (type: string, text: string) => {
    const found = classify(type, text, ["Cartera BBVA", "Uptevia"]);
    return (
      found && [found.kind, found.company, found.shares, found.price].filter((x) => x !== undefined)
    );
  };

  it("entiende los textos de BBVA", () => {
    expect(read("DEPOSIT", DIVIDEND)).toEqual(["dividend", "ENDESA"]);
    expect(read("TRANSFER_IN", OWN)).toEqual(["dividend", "BBVA"]);
    expect(read("WITHDRAWAL", PURCHASE)).toEqual(["purchase", "TELEFONICA"]);
    expect(read("DEPOSIT", SALE)).toEqual(["sale", "BBVA"]);
    expect(read("FEE", CUSTODY)).toEqual(["custody", "BBVA"]);
    expect(read("WITHDRAWAL", CUSTODY)).toEqual(["custody", "BBVA"]);
    expect(read("WITHDRAWAL", DIVIDEND)).toBeUndefined();
    expect(read("FEE", PURCHASE)).toBeUndefined();
    expect(read("DEPOSIT", "TRANSFERENCIA RECIBIDA")).toBeUndefined();
  });

  it("entiende los textos de ABANCA, aunque lleguen cortados", () => {
    expect(read("DEPOSIT", "DIVIDENDOS 1.200 BANCO SABADELL (ES0113860A34)")).toEqual([
      "dividend",
      "BANCO SABADELL",
      1200,
    ]);
    expect(read("WITHDRAWAL", "COMPRA 30 BANCO BILBAO VIZC. A 2,345 EUR (ES011321183")).toEqual([
      "purchase",
      "BANCO BILBAO VIZC.",
      30,
      2.345,
    ]);
    expect(read("WITHDRAWAL", "COMPRA EN COMERCIO A 30 EUR")).toBeUndefined();
  });

  it("reconoce a quien paga si se llama igual que una cartera", () => {
    expect(read("DEPOSIT", "UPTEVIA · ABONO POR TRANSFERENCIA // OTROS")).toEqual([
      "dividend",
      "Uptevia",
    ]);
    expect(read("DEPOSIT", "BBVA · ABONO POR TRANSFERENCIA")).toBeUndefined();
    expect(read("DEPOSIT", "ALGUIEN · PAGO DE UPTEVIA")).toBeUndefined();
  });

  it("encuentra la acción por el nombre del banco", () => {
    const assets = [
      { id: "1", symbol: "SAB", name: "Banco de Sabadell, S.A." },
      { id: "2", symbol: "TEF", name: "Telefónica, S.A." },
      { id: "3", symbol: "SAN", name: "Banco Santander, S.A." },
    ];
    expect(findAsset("BANCO DE SABADELL", assets)?.id).toBe("1");
    expect(findAsset("TELEFONICA", assets)?.id).toBe("2");
    expect(findAsset("BANCO SABADELL", assets)?.id).toBe("1");
    expect(findAsset("BANCO SANTAN", assets)?.id).toBe("3");
    expect(findAsset("BANCO", assets)).toBeUndefined();
    expect(findAsset("IBERDROLA", assets)).toBeUndefined();
  });

  it("acepta cualquier cartera de valores en euros y por transacciones", () => {
    const list = [
      BANK,
      PORTFOLIO,
      UPTEVIA,
      OLD,
      account("d", "En dólares", "SECURITIES", { currency: "USD" }),
      account("h", "Por posiciones", "SECURITIES", { trackingMode: "HOLDINGS" }),
      account("a", "Archivada", "SECURITIES", { isArchived: true }),
    ];
    expect(findPortfolios(list)).toEqual([PORTFOLIO, UPTEVIA, OLD]);
  });

  it("lee los números como se escriben aquí", () => {
    expect(parseNumber("3,576")).toBe(3.576);
    expect(parseNumber("3.576")).toBe(3.576);
    expect(parseNumber("1.234,5")).toBe(1234.5);
    expect(parseNumber(" ")).toBeNaN();
    expect(parseShares("2.500")).toBe(2500);
    expect(parseShares("2500")).toBe(2500);
  });
});

group("proponer", () => {
  it("deduce un dividendo completo sin que se escriba nada", async () => {
    const { movements, drafts } = await load(new FakeHost([...START, dividend]));
    const draft = drafts.get("div")!;
    expect(draft).toMatchObject({
      shares: 40,
      price: 0.5,
      gross: 2000,
      tax: 380,
      fee: 200,
      vat: 42,
    });
    expect(draft.problem).toBeUndefined();
    expect(draft.doubts).toEqual([]);
    expect(sentence(movements[0], draft, (value) => `${value / 100} €`)).toBe(
      "20 € brutos − 3.8 € de retención − 2 € de comisión − 0.42 € de IVA = 13.78 €",
    );
  });

  it("en una compra solo pide las acciones", async () => {
    const host = new FakeHost([...START, purchase]);
    expect((await load(host)).drafts.get("compra")?.problem).toBe("shares");
    const draft = (await load(host, { compra: { shares: "60" } })).drafts.get("compra")!;
    expect(draft).toMatchObject({ price: 4.025, gross: 24_150, tax: 48, fee: 900, vat: 0 });
    expect(draft.problem).toBeUndefined();
  });

  it("si se corrige el precio, la diferencia va a la comisión y avisa", async () => {
    const typed = { compra: { shares: "60", price: "4,00" } };
    const draft = (await load(new FakeHost([...START, purchase]), typed)).drafts.get("compra")!;
    expect(draft).toMatchObject({ gross: 24_000, tax: 48, fee: 1050, doubts: ["fee"] });
  });

  it("no acepta cifras con las que la comisión sea negativa", async () => {
    const typed = { compra: { shares: "60", price: "5" }, div: { price: "0,3" } };
    const { drafts } = await load(new FakeHost([...START, purchase, dividend]), typed);
    expect(drafts.get("compra")?.problem).toBe("fee");
    expect(drafts.get("div")?.problem).toBe("fee");
  });

  it("en una venta pide acciones y precio, y no deja vender más de las que hay", async () => {
    const host = new FakeHost([...START, sale]);
    expect((await load(host, { venta: { shares: "30" } })).drafts.get("venta")?.problem).toBe(
      "price",
    );
    const typed = { shares: "300", price: "1,25" };
    expect((await load(host, { venta: typed })).drafts.get("venta")?.problem).toBe("held");
    const draft = (await load(host, { venta: TYPED.venta })).drafts.get("venta")!;
    expect(draft).toMatchObject({ gross: 37_500, tax: 0, fee: 900, doubts: [] });
    expect(draft.problem).toBeUndefined();
  });

  it("cuenta las compras marcadas antes de un dividendo posterior, pero no las futuras", async () => {
    const later = bank(
      "div2",
      "DEPOSIT",
      "2025-05-08T23:30:00Z",
      String(dividendNetOf(3900, BBVA) / 100),
      DIVIDEND.replace("ENDESA", "TELEFONICA"),
    );
    const future = holding("f", "TRANSFER_IN", "2027-01-01T00:00:00Z", 5000, ASSETS.telefonica);
    const host = new FakeHost([...START, future, purchase, later]);
    const typed = { compra: { shares: "60" } };
    const draft = (await load(host, typed)).drafts.get("div2")!;
    expect(draft).toMatchObject({ shares: 260, price: 0.15, doubts: ["recent"] });
    expect((await load(host, typed, ["div2"])).drafts.get("div2")?.shares).toBe(200);
  });

  it("no puede registrar una empresa que no está en la cartera", async () => {
    const unknown = bank(
      "x",
      "DEPOSIT",
      "2025-03-10T23:30:00Z",
      "20",
      DIVIDEND.replace("ENDESA", "OTRA"),
    );
    const { movements, drafts } = await load(new FakeHost([...START, unknown]));
    expect(drafts.get("x")?.problem).toBe("asset");
    const host = new FakeHost([...START, unknown]);
    await expect(registerMovement(host, movements[0], drafts.get("x")!)).rejects.toThrow();
    expect(host.calls).toEqual([]);
  });
});

group("registrar", () => {
  const ALL = [...START, dividend, own, purchase, sale];

  it("crea la operación y el traspaso, los vincula y deja el efectivo a cero", async () => {
    const host = new FakeHost(ALL);
    await registerAll(host, TYPED);
    expect(created(host, "DIVIDEND").map(({ amount, fee, tax }) => [amount, fee, tax])).toEqual([
      ["13.78", "2", "4.22"],
      ["33.21", "0", "7.79"],
    ]);
    expect(created(host, "BUY")[0]).toMatchObject({
      amount: "250.98",
      quantity: "60",
      unitPrice: "4.025",
      fee: "9",
      tax: "0.48",
      description: "Compra de acciones de Telefónica, S.A.",
    });
    expect(created(host, "SELL")[0]).toMatchObject({ amount: "366", fee: "9", tax: "0" });
    expect(host.cashSteps().every((cash) => cash >= 0)).toBe(true);
    expect(host.cashSteps().at(-1)).toBe(0);
    expect(host.stored.find(({ id }) => id === "div")).toMatchObject({
      activityType: "TRANSFER_IN",
      amount: "13.78",
      description: DIVIDEND,
    });
    expect((await load(host)).movements.every(({ status }) => status === "done")).toBe(true);
  });

  it("si falla en cualquier paso, al repetirlo termina sin duplicar nada", async () => {
    for (const [movement, type] of [
      [dividend, "DIVIDEND"],
      [purchase, "BUY"],
      [sale, "SELL"],
    ] as const) {
      for (let step = 1; step <= 4; step += 1) {
        const host = new FakeHost([...START, movement]);
        host.failOnWrite = step;
        await expect(registerAll(host, TYPED)).rejects.toThrow("fallo simulado");
        const { movements } = await load(host);
        expect(movements[0].status).toBe(step === 1 ? "pending" : "partial");
        await registerAll(host, TYPED);
        expect(created(host, type)).toHaveLength(1);
        expect(host.stored).toHaveLength(START.length + 3);
        expect((await load(host)).movements[0].status).toBe("done");
        expect(host.cashSteps().at(-1)).toBe(0);
      }
    }
  });

  it("registra dos compras iguales del mismo día", async () => {
    const twin = { ...purchase, id: "gemela", date: "2025-05-05T09:15:00.000Z" };
    const host = new FakeHost([...START, purchase, twin]);
    await registerAll(host, { compra: { shares: "60" }, gemela: { shares: "60" } });
    expect(created(host, "BUY").map(({ description }) => description)).toEqual([
      "Compra de acciones de Telefónica, S.A.",
      "Compra de acciones de Telefónica, S.A. (2)",
    ]);
  });

  it("da por hecho lo que ya se vinculó a mano", async () => {
    const linked = {
      ...dividend,
      activityType: "TRANSFER_IN" as const,
      metadata: { flow: { is_external: false } },
    };
    const { movements } = await load(new FakeHost([...START, linked]));
    expect(movements[0].status).toBe("done");
  });

  it("avisa si la operación ya está en la cartera sin vincular", async () => {
    const manual = holding("m", "DIVIDEND", "2025-03-10T00:00:00Z", 40, ASSETS.endesa, {
      amount: "13.78",
    });
    const state = (movements: Movement[]) => [movements[0].status, movements[0].alreadyThere];
    expect(state((await load(new FakeHost([...START, dividend, manual]))).movements)).toEqual([
      "pending",
      true,
    ]);
    expect(state((await load(new FakeHost([...START, dividend]))).movements)).toEqual([
      "pending",
      false,
    ]);
  });
});

group("varias carteras", () => {
  const OTHER = account("banco2", "ABANCA — Corriente", "CASH");
  const ALL = [BANK, OTHER, PORTFOLIO, UPTEVIA, OLD];
  const LINKS = { [PORTFOLIO.id]: BANK.id, [UPTEVIA.id]: BANK.id, [OLD.id]: OTHER.id };
  const inside = (owner: { id: string; name: string }) => ({
    accountId: owner.id,
    accountName: owner.name,
  });
  const shares = holding("u1", "BUY", "2025-01-01T10:00:00Z", 50, ASSETS.axa, inside(UPTEVIA));
  // 50 × 2,00 = 100,00 − 12,80
  const paid = bank("pago", "DEPOSIT", "2025-05-13T10:00:00Z", "87.2", "UPTEVIA · ABONO // OTROS");
  const place = ({ portfolio }: Movement) => portfolio?.name;

  it("lleva cada movimiento a la cartera de su cuenta, y si la comparten decide el texto", async () => {
    const before = holding("o1", "BUY", "2024-01-01T10:00:00Z", 70, ASSETS.endesa, inside(OLD));
    const moved = holding(
      "o2",
      "TRANSFER_OUT",
      "2024-06-01T10:00:00Z",
      70,
      ASSETS.endesa,
      inside(OLD),
    );
    const text = "DIVIDENDOS 70 ENDESA (ES0130670112)";
    const old = {
      ...bank("viejo", "DEPOSIT", "2024-03-01T10:00:00Z", "27.99", text),
      ...inside(OTHER),
    };
    const host = new FakeHost([...START, before, moved, shares, old, dividend, paid], ALL, LINKS);
    const { movements, drafts } = await load(host);
    expect(movements.map(place)).toEqual(["Cartera ABANCA", "Cartera BBVA", "Uptevia"]);
    expect(drafts.get("viejo")).toMatchObject({ shares: 70, price: 0.5, fee: 30, vat: 6 });
    // Who pays is only a hint: it is not ticked by itself.
    expect(movements.map(isReady)).toEqual([true, true, false]);
  });

  it("registra un pago de Uptevia con la retención francesa, o como venta", async () => {
    const host = new FakeHost([...START, shares, paid], ALL, LINKS);
    expect((await load(host)).drafts.get("pago")).toMatchObject({
      price: 2,
      tax: 1280,
      fee: 0,
      doubts: [],
    });
    await registerAll(host);
    expect(created(host, "DIVIDEND")[0]).toMatchObject({
      accountId: UPTEVIA.id,
      amount: "87.2",
      tax: "12.8",
    });
    expect(host.cashSteps(UPTEVIA)).toEqual([8720, 0]);

    const selling = new FakeHost([...START, shares, paid], ALL, LINKS);
    await registerAll(selling, { pago: { shares: "10", price: "8,72" } }, { pago: "sale" });
    expect(created(selling, "SELL")[0]).toMatchObject({
      accountId: UPTEVIA.id,
      quantity: "10",
      fee: "0",
    });
    expect((await load(selling)).movements[0].status).toBe("done");
  });

  it("solo mira las cuentas vinculadas, y sigue a la cartera si cambia de cuenta", async () => {
    const elsewhere = { ...paid, ...inside(OTHER) };
    const host = new FakeHost([...START, shares, dividend, elsewhere], ALL, LINKS);
    expect((await load(host)).movements.map(({ id }) => id)).toEqual(["div"]);
    await saveLinks(host, { [UPTEVIA.id]: OTHER.id });
    expect((await load(host)).movements.map(({ id }) => id)).toEqual(["pago"]);
    await saveLinks(host, {});
    expect((await load(host)).movements).toEqual([]);
  });

  it("olvida los vínculos con cuentas o carteras que ya no están", async () => {
    const links = { [PORTFOLIO.id]: BANK.id, [UPTEVIA.id]: "borrada", borrada: BANK.id };
    const setup = await readSetup(new FakeHost([], ALL, links));
    expect(setup.links).toEqual({ [PORTFOLIO.id]: BANK.id });
    expect(setup.banks).toEqual([BANK, OTHER]);
  });

  it("oculta solo carteras sin cuenta, y vuelven a salir al vincularlas", async () => {
    const host = new FakeHost([], ALL, { [PORTFOLIO.id]: BANK.id });
    expect((await readSetup(host)).hidden).toEqual([]);
    await saveHidden(host, [PORTFOLIO.id, OLD.id, "borrada"]);
    expect((await readSetup(host)).hidden).toEqual([OLD.id]);
    await saveLinks(host, { [OLD.id]: OTHER.id });
    expect((await readSetup(host)).hidden).toEqual([PORTFOLIO.id]);
  });

  it("no adivina si dos carteras de la cuenta encajan, y no necesita el nombre si hay una", async () => {
    const second = account("otra", "Otra BBVA", "SECURITIES");
    const both = { [PORTFOLIO.id]: BANK.id, [second.id]: BANK.id };
    const accounts = [BANK, PORTFOLIO, second];
    const host = new FakeHost([...START, purchase], accounts, both);
    expect((await load(host, TYPED)).drafts.get("compra")?.problem).toBe("portfolio");

    const renamed = account("otra", "Mis acciones", "SECURITIES");
    const one = new FakeHost([...START, purchase], [BANK, PORTFOLIO, renamed], { otra: BANK.id });
    expect((await load(one, TYPED)).movements.map(place)).toEqual(["Mis acciones"]);
  });

  it("lo que quedó a medias se termina en su cartera aunque cambie el vínculo", async () => {
    const host = new FakeHost([...START, purchase], ALL, LINKS);
    host.failOnWrite = 2;
    await expect(registerAll(host, TYPED)).rejects.toThrow("fallo simulado");
    await saveLinks(host, { [OLD.id]: BANK.id });
    await registerAll(host, TYPED);
    expect(created(host, "BUY")[0].accountId).toBe(PORTFOLIO.id);
    expect(host.cashSteps()).toEqual([25_098, 0]);
  });

  it("cuenta las acciones recibidas como dividendo", async () => {
    const kind = holding("k", "DIVIDEND", "2025-02-01T10:00:00Z", 5, ASSETS.endesa, {
      subtype: "DIVIDEND_IN_KIND",
    });
    expect((await load(new FakeHost([...START, kind, dividend]))).drafts.get("div")?.shares).toBe(
      45,
    );
  });
});

group("custodia", () => {
  it("se propone en la cartera del banco, sin marcar", async () => {
    const { movements, drafts } = await load(new FakeHost([...START, custody]));
    expect(movements[0]).toMatchObject({ kind: "custody", portfolio: { id: PORTFOLIO.id } });
    expect(isReady(movements[0])).toBe(false);
    expect(drafts.get("custodia")).toMatchObject({ fee: 2904, doubts: [] });
    expect(drafts.get("custodia")?.problem).toBeUndefined();
  });

  it("se registra como comisión con su transferencia, y se retoma si falla", async () => {
    for (let step = 1; step <= 5; step += 1) {
      const host = new FakeHost([...START, custody]);
      host.failOnWrite = step;
      if (step <= 4) await expect(registerAll(host)).rejects.toThrow("fallo simulado");
      await registerAll(host);
      expect(created(host, "FEE")).toHaveLength(1);
      expect(created(host, "FEE")[0]).toMatchObject({ amount: "29.04", assetId: "", fee: null });
      expect(host.stored).toHaveLength(START.length + 3);
      expect(host.cashSteps()).toEqual([2904, 0]);
      expect(host.stored.find(({ id }) => id === "custodia")).toMatchObject({
        activityType: "TRANSFER_OUT",
        amount: "29.04",
      });
      expect((await load(host)).movements[0].status).toBe("done");
    }
  });

  it("avisa si la cartera ya tiene esa comisión", async () => {
    const manual = holding("m", "FEE", "2025-07-01T00:00:00Z", 0, {}, { amount: "29.04" });
    expect((await load(new FakeHost([...START, custody, manual]))).movements[0].alreadyThere).toBe(
      true,
    );
  });
});
