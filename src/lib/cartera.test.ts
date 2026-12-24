import { describe as group, expect, it } from "vitest";
import { ASSETS, BANK, FakeHost, PORTFOLIO, account, bank, holding } from "../test/fakeHost";
import { describe as sentence } from "./describe";
import { readBankActivities, readPortfolio, registerMovement } from "./host";
import {
  buildMovements,
  classify,
  findAsset,
  findPortfolio,
  parseNumber,
  parseShares,
  resolveDrafts,
  type Movement,
  type Typed,
} from "./movements";
import {
  dividendNetOf,
  pricePerShare,
  purchaseTotalOf,
  solveDividend,
  solvePurchase,
  valueOf,
  withholdingOf,
} from "./tariff";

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

async function load(host: FakeHost, typed: Record<string, Typed> = {}, selected?: string[]) {
  const portfolio = await readPortfolio(host, PORTFOLIO);
  const movements = buildMovements(await readBankActivities(host), portfolio);
  const chosen = new Set(selected ?? movements.map(({ id }) => id));
  const drafts = resolveDrafts(movements, portfolio, typed, chosen);
  return { movements, drafts };
}

async function registerAll(host: FakeHost, typed: Record<string, Typed> = {}) {
  const { movements, drafts } = await load(host, typed);
  for (const movement of movements.filter(({ status }) => status !== "done"))
    await registerMovement(host, movement, drafts.get(movement.id)!, PORTFOLIO);
}

const created = (host: FakeHost, type: string) =>
  host.stored.filter(({ id, activityType }) => id.startsWith("nuevo") && activityType === type);

const TYPED = {
  compra: { shares: "60" },
  venta: { shares: "30", price: "12,5" },
};

group("tarifa", () => {
  it("redondea hacia abajo el medio céntimo de la retención", () => {
    expect(withholdingOf(3750)).toBe(712);
    expect(withholdingOf(1250)).toBe(237);
    expect(withholdingOf(2710)).toBe(515);
  });

  it("cobra el mínimo, y el porcentaje a partir de 800 € tras la retención", () => {
    expect(dividendNetOf(3750, false)).toBe(2796);
    expect(dividendNetOf(125_000, false)).toBe(100_944);
    expect(dividendNetOf(10_000, true)).toBe(8100);
  });

  it("vuelve siempre del neto a un dividendo que da ese neto", () => {
    for (const ownShares of [true, false]) {
      for (let gross = 300; gross < 400_000; gross += 7) {
        const net = dividendNetOf(gross, ownShares);
        const price = solveDividend(net, 100, ownShares);
        expect(dividendNetOf(valueOf(100, price!), ownShares)).toBe(net);
      }
    }
  });

  it("vuelve siempre del total a un precio que da ese total", () => {
    for (const ownShares of [true, false]) {
      for (let gross = 300; gross < 400_000; gross += 7) {
        const total = purchaseTotalOf(gross, ownShares);
        const price = solvePurchase(total, 50, ownShares);
        expect(purchaseTotalOf(valueOf(50, price!), ownShares)).toBe(total);
      }
    }
  });

  it("no inventa un precio cuando la tarifa no puede dar ese importe", () => {
    expect(solvePurchase(500, 10, false)).toBeUndefined();
  });

  it("elige el precio con menos decimales", () => {
    expect(pricePerShare(24_150, 60)).toBe(4.025);
    expect(pricePerShare(10_000, 3)).toBe(33.333);
  });
});

group("reconocer", () => {
  it("distingue las tres operaciones y deja fuera el resto", () => {
    expect(classify("DEPOSIT", DIVIDEND)).toEqual({ kind: "dividend", company: "ENDESA" });
    expect(classify("TRANSFER_IN", OWN)).toEqual({ kind: "dividend", company: "BBVA" });
    expect(classify("WITHDRAWAL", PURCHASE)).toEqual({ kind: "purchase", company: "TELEFONICA" });
    expect(classify("DEPOSIT", SALE)).toEqual({ kind: "sale", company: "BBVA" });
    expect(classify("DEPOSIT", DIVIDEND.replace("ENDESA", "BANCO DE SABADELL"))?.company).toBe(
      "BANCO DE SABADELL",
    );
    expect(classify("WITHDRAWAL", DIVIDEND)).toBeUndefined();
    expect(
      classify("WITHDRAWAL", "VALORES - ADMINISTRACION DE DEPOSITOS // OTROS // 0182000000000000"),
    ).toBeUndefined();
    expect(classify("DEPOSIT", "TRANSFERENCIA RECIBIDA")).toBeUndefined();
  });

  it("encuentra la acción por el nombre del banco", () => {
    const assets = [
      { id: "1", symbol: "SAB", name: "Banco de Sabadell, S.A." },
      { id: "2", symbol: "TEF", name: "Telefónica, S.A." },
      { id: "3", symbol: "SAN", name: "Banco Santander, S.A." },
    ];
    expect(findAsset("BANCO DE SABADELL", assets)?.id).toBe("1");
    expect(findAsset("TELEFONICA", assets)?.id).toBe("2");
    expect(findAsset("BANCO", assets)).toBeUndefined();
    expect(findAsset("IBERDROLA", assets)).toBeUndefined();
  });

  it("solo acepta una cartera de valores de BBVA, en euros y por transacciones", () => {
    const other = account("x", "Otra BBVA", "SECURITIES");
    expect(findPortfolio([BANK, PORTFOLIO])).toEqual({ status: "ready", account: PORTFOLIO });
    expect(findPortfolio([BANK, account("y", "Letras", "SECURITIES")]).status).toBe("missing");
    expect(findPortfolio([PORTFOLIO, other]).status).toBe("ambiguous");
    expect(findPortfolio([PORTFOLIO, { ...other, isArchived: true }]).status).toBe("ready");
  });

  it("lee los números como se escriben aquí", () => {
    expect(parseNumber("3,576")).toBe(3.576);
    expect(parseNumber("3.576")).toBe(3.576);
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
      String(dividendNetOf(3900, false) / 100),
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
    await expect(
      registerMovement(host, movements[0], drafts.get("x")!, PORTFOLIO),
    ).rejects.toThrow();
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
