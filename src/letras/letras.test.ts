import type { ActivityDetails } from "@wealthfolio/addon-sdk";
import { describe, expect, it } from "vitest";
import {
  ASSETS,
  BANK,
  FakeHost,
  LETRAS,
  PORTFOLIO,
  account,
  bank,
  holding,
} from "../test/fakeHost";
import { readBooks, readSetup, registerMovement as registerShares } from "../lib/host";
import { buildMovements as buildShares, resolveDrafts } from "../lib/movements";
import {
  readBankActivities,
  readLetrasActivities,
  readLetrasSetup,
  registerLetras,
  saveAccount,
} from "./host";
import {
  buildLegs,
  buildMovements,
  classify,
  commissionOf,
  findLetrasAccount,
  findOversold,
  isValidNominal,
  suggestNominal,
  summarize,
  type Movement,
} from "./movements";

const PURCHASE = "BANCO DE ESPAÑA. N. DE BOLETIN 0001 000001 . SUSCRIPCIÓN DE D";
const LEFTOVER =
  "BANCO DE ESPA A. MADRID.- SUSCRIPCIONES DEUDA PUBLICA · TRANSFERENCIA RECIBIDA // SOBRANTES POR SUSCRIPCIONES";
const PAYMENT = "BANCO DE ESPA A.SALDOS DEUDA PUBLICA ANOTADA · TRANSFERENCIA A SU FAVOR";

/** What was saved before Wealthfolio 3.14.0: the bank's text, in the note. */
const bankActivity = (
  id: string,
  type: string,
  date: string,
  amount: string,
  comment: string,
  extra: Partial<ActivityDetails> = {},
): ActivityDetails => ({
  ...bank(id, type, date, amount, ""),
  description: undefined,
  comment,
  metadata: { addons: { "enable-banking-sync": { entryReference: `ref-${id}` } } },
  ...extra,
});

const purchase = bankActivity("compra", "WITHDRAWAL", "2025-01-10T09:00:00Z", "5000", PURCHASE);
const leftover = bankActivity("sobrante", "DEPOSIT", "2025-01-17T02:00:00Z", "24.75", LEFTOVER);
const renewal = bankActivity("renovacion", "DEPOSIT", "2025-04-11T01:00:00Z", "31.07", PAYMENT);
const redemption = bankActivity(
  "vencimiento",
  "DEPOSIT",
  "2025-07-11T01:00:00Z",
  "4992.5",
  PAYMENT,
);
const ALL = [purchase, leftover, renewal, redemption];

const letrasHost = (activities: ActivityDetails[]) => new FakeHost(activities, [BANK, LETRAS]);

async function load(host: FakeHost): Promise<Movement[]> {
  return buildMovements(await readBankActivities(host), await readLetrasActivities(host, LETRAS));
}

async function registerAll(host: FakeHost): Promise<void> {
  for (const movement of await load(host)) {
    if (movement.status === "registered") continue;
    await registerLetras(host, movement, movement.nominal, LETRAS);
  }
}

const own = (movement: Movement) => movement.nominal;

describe("classify", () => {
  it("recognises the bank's different spellings", () => {
    for (const note of [
      "BANCO DE ESPAÑA. N DE BOLETÍN 0002. SUSCRIPCIÓN DE D",
      "BANCO DE ESPANA. N. DE BOLETiN 0003. SUSCRIPCIoN DE DEUDA",
      "BANCO DE ESPANA. N. de boletin 0004 . Suscripcion de Deuda.",
    ]) {
      expect(classify("WITHDRAWAL", note)).toBe("purchase");
    }
    expect(classify("DEPOSIT", LEFTOVER)).toBe("leftover");
    expect(classify("DEPOSIT", PAYMENT)).toBe("payment");
  });

  it("ignores everything else", () => {
    expect(classify("WITHDRAWAL", "BANCO DE ESPAÑA. TASA")).toBeUndefined();
    expect(classify("DEPOSIT", PURCHASE)).toBeUndefined();
    expect(classify("DEPOSIT", "TRASPASO PARA LETRAS DEL TESORO")).toBeUndefined();
    expect(classify("DEPOSIT", undefined)).toBeUndefined();
  });
});

describe("suggestNominal", () => {
  it("takes as capital what is close to a multiple of 1.000 €", () => {
    expect(suggestNominal(499250)).toBe(500000);
    expect(suggestNominal(504821)).toBe(500000);
    expect(suggestNominal(998500)).toBe(1000000);
    expect(suggestNominal(500000)).toBe(500000);
  });

  it("takes the rest as interest only", () => {
    for (const amount of [2475, 9360, 60000, 150000]) expect(suggestNominal(amount)).toBe(0);
  });

  it("only accepts multiples of 1.000 € that fit in the money received", () => {
    for (const nominal of [0, 400000, 500000]) expect(isValidNominal(nominal, 499250)).toBe(true);
    for (const nominal of [499250, 600000, -100000, Number.NaN]) {
      expect(isValidNominal(nominal, 499250)).toBe(false);
    }
  });
});

describe("commissionOf", () => {
  it("is 0,15 % of what was sent, between 0,90 € and 200 €", () => {
    expect(commissionOf(499250)).toBe(750);
    expect(commissionOf(504821)).toBe(758);
    expect(commissionOf(4120)).toBe(90);
    expect(commissionOf(200_000_00 - 200_00)).toBe(200_00);
  });
});

describe("buildLegs", () => {
  it("splits a redemption above its face value into capital and interest", () => {
    const [movement] = buildMovements([{ ...redemption, amount: "5048.21" }], []);
    expect(buildLegs(movement, movement.nominal)).toMatchObject([
      { activityType: "SELL", nominal: 500000, amount: 499242, fee: 758 },
      { activityType: "INTEREST", amount: 5579 },
      { activityType: "TRANSFER_OUT", amount: 504821 },
    ]);
  });

  it("takes the commission off a renewal, but not off a new purchase", () => {
    const [first, second] = buildMovements([leftover, renewal], []);
    expect(buildLegs(first, 0)[0]).toMatchObject({ amount: 2475, fee: 0 });
    expect(buildLegs(second, 0)[0]).toMatchObject({ amount: 3107, fee: 90 });
  });

  it("books what is missing as a commission", () => {
    const [movement] = buildMovements([redemption], []);
    expect(buildLegs(movement, movement.nominal)).toMatchObject([
      { activityType: "SELL", nominal: 500000, amount: 499250, fee: 750 },
      { activityType: "TRANSFER_OUT", amount: 499250 },
    ]);
  });
});

describe("registering", () => {
  it("leaves the capital out, no cash behind and every movement linked", async () => {
    const host = letrasHost(ALL);
    await registerAll(host);

    expect(host.heldSteps(LETRAS)).toEqual([5, 0]);
    const trades = host.stored.filter(({ assetSymbol }) => assetSymbol === "LETRAS");
    expect(new Set(trades.map(({ unitPrice }) => unitPrice && Number(unitPrice)))).toEqual(
      new Set([1000, null]),
    );
    expect(Math.min(...host.cashSteps(LETRAS))).toBe(0);
    expect(host.cashSteps(LETRAS).at(-1)).toBe(0);
    expect(host.sum("INTEREST")).toBe(55.82);
    expect(host.sum("INTEREST", "fee")).toBe(0.9);
    expect(host.sum("SELL", "fee")).toBe(7.5);
    const bank = host.stored.filter((activity) => activity.accountId === BANK.id);
    expect(bank.map((activity) => activity.activityType)).toEqual([
      "TRANSFER_OUT",
      "TRANSFER_IN",
      "TRANSFER_IN",
      "TRANSFER_IN",
    ]);
    expect((await load(host)).map((movement) => movement.status)).toEqual(
      ALL.map(() => "registered"),
    );
  });

  it("writes its text in the description and leaves the note empty", async () => {
    const host = letrasHost(ALL);
    await registerAll(host);
    const own = host.stored.filter((activity) => activity.accountId === LETRAS.id);
    expect(new Set(own.map((activity) => activity.description))).toEqual(
      new Set([
        "Compra de Letras del Tesoro",
        "Devolución de Letras del Tesoro",
        "Intereses de Letras del Tesoro",
      ]),
    );
    expect(own.filter((activity) => activity.comment)).toEqual([]);
  });

  it("keeps the bank's note, amount and reference", async () => {
    const host = letrasHost([purchase]);
    await registerAll(host);
    const bank = host.stored.find((activity) => activity.id === purchase.id);
    expect(bank).toMatchObject({ comment: PURCHASE, amount: "5000", date: purchase.date });
    expect(bank?.metadata).toMatchObject({
      addons: { "enable-banking-sync": { entryReference: "ref-compra" } },
    });
  });

  it("reads the bank's text in the description, with the note empty or yours", async () => {
    const inDescription = ALL.map((activity, index) => ({
      ...activity,
      description: activity.comment,
      comment: index === 0 ? "Para el verano" : undefined,
    }));
    const host = letrasHost(inDescription);
    expect((await load(host)).map((movement) => movement.direction)).toEqual(
      (await load(letrasHost(ALL))).map((movement) => movement.direction),
    );
    await registerAll(host);
    expect((await load(host)).map((movement) => movement.status)).toEqual(
      ALL.map(() => "registered"),
    );
    const bank = host.stored.find((activity) => activity.id === purchase.id);
    expect(bank).toMatchObject({ description: PURCHASE, comment: "Para el verano" });
  });

  it("does nothing the second time", async () => {
    const host = letrasHost(ALL);
    await registerAll(host);
    const before = host.calls.length;
    await registerAll(host);
    expect(host.calls).toHaveLength(before);
  });

  it("finishes what was left half done, wherever it stopped", async () => {
    const complete = letrasHost([purchase, { ...redemption, amount: "5048.21" }]);
    await registerAll(complete);
    const writes = complete.calls.length;

    for (let stop = 1; stop <= writes; stop += 1) {
      const host = letrasHost([purchase, { ...redemption, amount: "5048.21" }]);
      host.failOnWrite = stop;
      await expect(registerAll(host)).rejects.toThrow("fallo simulado");
      await registerAll(host);

      expect(host.stored, `stopping at write ${stop}`).toHaveLength(complete.stored.length);
      expect(host.cashSteps(LETRAS).at(-1)).toBe(0);
      expect(host.heldSteps(LETRAS)).toEqual([5, 0]);
      expect((await load(host)).every((movement) => movement.status === "registered")).toBe(true);
    }
  });

  it("registers two identical purchases of the same day", async () => {
    const host = letrasHost([purchase, { ...purchase, id: "compra-2" }]);
    await registerAll(host);
    expect(host.heldSteps(LETRAS)).toEqual([5, 10]);
  });

  it("registers two identical purchases of the same day at different times", async () => {
    const later = { ...purchase, id: "otra", date: "2025-01-10T12:30:00.000Z" };
    const host = letrasHost([purchase, later]);
    await registerAll(host);
    expect((await load(host)).map(({ status }) => status)).toEqual(["registered", "registered"]);
    const buys = host.stored.filter(({ activityType }) => activityType === "BUY");
    expect(buys.map(({ description }) => description)).toEqual([
      "Compra de Letras del Tesoro",
      "Compra de Letras del Tesoro (2)",
    ]);
  });

  it("registers two redemptions of the same day that only differ in their interest", async () => {
    const first = bankActivity("d1", "DEPOSIT", "2025-07-11T01:00:00Z", "5010", PAYMENT);
    const second = bankActivity("d2", "DEPOSIT", "2025-07-11T02:00:00Z", "5010.05", PAYMENT);
    const buys = ["c1", "c2"].map((id, index) => ({
      ...purchase,
      id,
      date: `2025-01-1${index}T09:00:00.000Z`,
    }));
    const host = letrasHost([...buys, first, second]);
    await registerAll(host);
    expect((await load(host)).every(({ status }) => status === "registered")).toBe(true);
    expect(host.stored.filter(({ activityType }) => activityType === "SELL")).toHaveLength(2);
  });

  it("uses the number of Letras the user wrote", async () => {
    const host = letrasHost([purchase, { ...redemption, amount: "2100" }]);
    const [first, second] = await load(host);
    expect(second).toMatchObject({ nominal: 200000, nominalEditable: true });
    await registerLetras(host, first, first.nominal, LETRAS);
    await registerLetras(host, second, 100000, LETRAS);
    expect(host.heldSteps(LETRAS)).toEqual([5, 4]);
    expect(host.sum("INTEREST")).toBe(1103.15);
    expect(host.cashSteps(LETRAS).at(-1)).toBe(0);
    expect((await load(host))[1]).toMatchObject({ nominal: 100000, nominalEditable: false });
  });
});

describe("buildMovements", () => {
  it("marks apart the movements that were already transfers", () => {
    const [movement] = buildMovements([{ ...purchase, activityType: "TRANSFER_OUT" }], []);
    expect(movement).toMatchObject({ status: "pending", foreignTransfer: true });
  });

  it("offers again a movement unlinked by hand", async () => {
    const host = letrasHost([purchase]);
    await registerAll(host);
    const bank = host.stored.find((activity) => activity.id === purchase.id)!;
    bank.metadata = { ...bank.metadata, flow: { is_external: true } };
    expect((await load(host))[0]).toMatchObject({ status: "partial", foreignTransfer: false });
  });

  it("skips other currencies and empty amounts", () => {
    const others = [
      { ...purchase, currency: "USD" },
      { ...purchase, id: "cero", amount: "0" },
    ] as ActivityDetails[];
    expect(buildMovements(others, [])).toEqual([]);
  });
});

describe("findOversold", () => {
  it("warns when a redemption is selected without its purchase", async () => {
    const host = letrasHost(ALL);
    const movements = await load(host);
    const everything = new Set(movements.map((movement) => movement.id));
    expect(findOversold(movements, [], everything, own).size).toBe(0);
    expect([...findOversold(movements, [], new Set(["vencimiento"]), own)]).toEqual([
      "vencimiento",
    ]);
  });

  it("counts what the account already has", async () => {
    const host = letrasHost(ALL);
    const [first] = await load(host);
    await registerLetras(host, first, first.nominal, LETRAS);
    const letras = await readLetrasActivities(host, LETRAS);
    const movements = await load(host);
    expect(findOversold(movements, letras, new Set(["vencimiento"]), own).size).toBe(0);
    expect(findOversold(movements, letras, new Set(["vencimiento"]), () => 600000).size).toBe(1);
  });
});

describe("summarize", () => {
  it("adds up only what the Letras account has", async () => {
    const host = letrasHost(ALL);
    expect(summarize(await readLetrasActivities(host, LETRAS))).toEqual({
      bought: 0,
      returned: 0,
      interest: 0,
      fees: 0,
    });
    await registerAll(host);
    expect(summarize(await readLetrasActivities(host, LETRAS))).toEqual({
      bought: 500000,
      returned: 500000,
      interest: 2475 + 3107 + 90,
      fees: 750 + 90,
      since: 2025,
    });
  });
});

describe("readLetrasSetup", () => {
  const other = account("otra", "Cartera", "SECURITIES");

  it("keeps the account after renaming it", async () => {
    const host = new FakeHost(ALL, [BANK, other, LETRAS]);
    await registerAll(host);
    expect((await readLetrasSetup(host)).account).toEqual({ status: "ready", account: LETRAS });
    const renamed = { ...LETRAS, name: "Banco de España" };
    host.accountList = [BANK, other, renamed];
    const setup = await readLetrasSetup(host);
    expect(setup.account).toEqual({ status: "ready", account: renamed });
    expect(setup.options).toEqual([other, renamed]);
    expect(setup.elsewhere).toEqual([]);
    const movements = buildMovements(await readBankActivities(host), setup.letrasActivities);
    expect(movements.map(({ status }) => status)).toEqual(ALL.map(() => "registered"));
  });

  it("says where the Letras are when another account is chosen", async () => {
    const host = new FakeHost(ALL, [BANK, other, LETRAS]);
    await registerAll(host);
    await saveAccount(host, other.id);
    expect(await readLetrasSetup(host)).toMatchObject({
      account: { status: "ready", account: other },
      letrasActivities: [],
      elsewhere: [LETRAS.name],
    });
  });

  it("finds the account the separate Letras add-on used, whatever its name", async () => {
    const before = letrasHost(ALL);
    await registerAll(before);
    const renamed = { ...LETRAS, name: "Banco de España" };
    const host = new FakeHost(before.stored, [BANK, other, renamed]);
    const setup = await readLetrasSetup(host);
    expect(setup).toMatchObject({ account: { status: "ready", account: renamed }, elsewhere: [] });
    const movements = buildMovements(await readBankActivities(host), setup.letrasActivities);
    expect(movements.map(({ status }) => status)).toEqual(ALL.map(() => "registered"));
  });

  it("does not guess when two accounts have Letras", async () => {
    const before = letrasHost(ALL);
    await registerAll(before);
    const split = before.stored.map((one, index) =>
      one.accountId === LETRAS.id && index % 2
        ? { ...one, accountId: other.id, accountName: other.name }
        : one,
    );
    const renamed = { ...LETRAS, name: "Banco de España" };
    const setup = await readLetrasSetup(new FakeHost(split, [BANK, other, renamed]));
    expect(setup.account).toEqual({ status: "missing" });
    expect(setup.elsewhere).toHaveLength(2);
  });

  it("does not take the bank's or the user's own activities for registered ones", async () => {
    const mine = bankActivity("mio", "BUY", "2025-01-10T09:00:00Z", "1000", "Letras del Tesoro", {
      accountId: other.id,
      accountName: other.name,
    });
    const host = new FakeHost([...ALL, mine], [BANK, other, LETRAS]);
    expect((await readLetrasSetup(host)).elsewhere).toEqual([]);
  });
});

describe("findLetrasAccount", () => {
  it("prefers the chosen account, and goes by the name if it no longer exists", () => {
    const chosen = account("x", "Banco de España", "SECURITIES");
    const accounts = [BANK, LETRAS, chosen];
    expect(findLetrasAccount(accounts, "x")).toEqual({ status: "ready", account: chosen });
    expect(findLetrasAccount(accounts, "borrada")).toEqual({
      status: "ready",
      account: LETRAS,
    });
    const archived = { ...chosen, isArchived: true };
    expect(findLetrasAccount([LETRAS, archived], "x")).toEqual({
      status: "unsuitable",
      account: archived,
    });
  });

  it("accepts any name with the word Letras", () => {
    const numbered = account("x", "Mis Letras del Tesoro", "SECURITIES");
    expect(findLetrasAccount([BANK, numbered])).toEqual({
      status: "ready",
      account: numbered,
    });
  });

  it("says when the account is missing or is not a securities account", () => {
    expect(findLetrasAccount([BANK])).toEqual({ status: "missing" });
    const cash = account("x", "Letras", "CASH");
    expect(findLetrasAccount([cash])).toEqual({ status: "unsuitable", account: cash });
    const archived = { ...LETRAS, isArchived: true };
    expect(findLetrasAccount([archived])).toEqual({ status: "missing" });
  });
});

describe("together with the shares", () => {
  const START = [holding("h", "BUY", "2025-01-01T10:00:00Z", 40, ASSETS.endesa)];
  const dividend = bank(
    "div",
    "DEPOSIT",
    "2025-04-11T01:00:00Z",
    "13.78",
    "VALORES - ABONO DE DIVIDENDOS // DIVIDENDOS RECIBIDOS // 12345678-A.ENDESA",
  );
  // Named like who sends the Letras' money, which could pass for a portfolio that pays.
  const letras = { ...LETRAS, name: "Banco de España" };
  const links = { [PORTFOLIO.id]: BANK.id, [LETRAS.id]: BANK.id };

  async function both(host: FakeHost) {
    const own = await readLetrasSetup(host);
    if (own.account.status !== "ready") throw new Error("sin cuenta");
    const setup = await readSetup(host, own.account.account.id);
    const { activities, bank: found } = await readBooks(host, setup);
    return {
      setup,
      activities,
      shares: buildShares(found, setup.portfolios, activities, setup.links),
      letras: buildMovements(await readBankActivities(host), own.letrasActivities),
    };
  }

  it("gives each movement to one of the two only, and registers both", async () => {
    const host = new FakeHost([...START, ...ALL, dividend], [BANK, PORTFOLIO, letras], links);
    await saveAccount(host, letras.id);
    const found = await both(host);
    expect(found.setup.portfolios).toEqual([PORTFOLIO]);
    expect(found.setup.links).toEqual({ [PORTFOLIO.id]: BANK.id });
    expect(found.shares.map(({ id }) => id)).toEqual(["div"]);
    expect(found.letras.map(({ id }) => id)).toEqual(ALL.map(({ id }) => id));

    const drafts = resolveDrafts(found.shares, found.activities, {}, new Set(["div"]));
    await registerShares(host, found.shares[0], drafts.get("div")!);
    for (const movement of found.letras)
      await registerLetras(host, movement, movement.nominal, letras);

    const after = await both(host);
    expect(after.shares.map(({ status }) => status)).toEqual(["done"]);
    expect(after.letras.every(({ status }) => status === "registered")).toBe(true);
    expect(host.cashSteps(letras).at(-1)).toBe(0);
    expect(host.cashSteps(PORTFOLIO).at(-1)).toBe(0);
    expect(host.heldSteps(letras)).toEqual([5, 0]);
  });
});
