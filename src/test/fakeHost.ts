import type { Account, ActivityDetails } from "@wealthfolio/addon-sdk";
import type { Host } from "../lib/wealthfolio";
import type { Links } from "../lib/movements";

/**
 * A stand-in for Wealthfolio 3.14.1 that keeps activities in memory and applies
 * the rules the add-on depends on, as they are in its source: how a trade's total
 * is checked, what the lines of fee and tax add up to, how repeated activities are
 * refused, what a patch keeps and what linking demands.
 */

type Stored = ActivityDetails & { order: number; group?: string };

export function account(id: string, name: string, accountType: string, extra = {}): Account {
  return {
    id,
    name,
    accountType,
    currency: "EUR",
    isArchived: false,
    isActive: true,
    trackingMode: "TRANSACTIONS",
    ...extra,
  } as unknown as Account;
}

export const PORTFOLIO = account("cartera", "Cartera BBVA", "SECURITIES");
export const BANK = account("banco", "Cuenta corriente", "CASH");
export const UPTEVIA = account("uptevia", "Uptevia", "SECURITIES");
export const OLD = account("antigua", "Cartera ABANCA", "SECURITIES", { isActive: false });

export const LETRAS = account("letras", "Letras del Tesoro", "SECURITIES");

export const ASSETS = {
  bbva: {
    assetId: "a-bbva",
    assetSymbol: "BBVA",
    assetName: "Banco Bilbao Vizcaya Argentaria, S.A.",
  },
  endesa: { assetId: "a-ele", assetSymbol: "ELE", assetName: "Endesa, S.A." },
  axa: { assetId: "a-cs", assetSymbol: "CS", assetName: "AXA SA" },
  telefonica: { assetId: "a-tef", assetSymbol: "TEF", assetName: "Telefónica, S.A." },
};

function activity(id: string, type: string, date: string, owner: Account, extra: object) {
  return {
    id,
    activityType: type,
    date: new Date(date).toISOString(),
    currency: "EUR",
    accountId: owner.id,
    accountName: owner.name,
    assetId: "",
    assetSymbol: "",
    amount: null,
    quantity: null,
    unitPrice: null,
    fee: null,
    tax: null,
    metadata: {},
    ...extra,
  } as unknown as ActivityDetails;
}

export const bank = (id: string, type: string, date: string, amount: string, description: string) =>
  activity(id, type, date, BANK, {
    amount,
    description,
    metadata: { addons: { "enable-banking-sync": { bank: "BBVA" } } },
  });

export const holding = (
  id: string,
  type: string,
  date: string,
  quantity: number,
  asset: object,
  extra = {},
) => activity(id, type, date, PORTFOLIO, { quantity: String(quantity), ...asset, ...extra });

const parse = (metadata: unknown): Record<string, unknown> =>
  typeof metadata === "string"
    ? JSON.parse(metadata)
    : ((metadata ?? {}) as Record<string, unknown>);

const cents = (value: unknown) => Math.round(Number(value ?? 0) * 100);

export class FakeHost implements Host {
  stored: Stored[];
  calls: string[] = [];
  /** Throws on the n-th write (1 = the first one). */
  failOnWrite?: number;
  private writes = 0;
  private next = 1;

  constructor(
    activities: ActivityDetails[],
    public accountList: Account[] = [BANK, PORTFOLIO],
    links: Links = { [PORTFOLIO.id]: BANK.id },
  ) {
    this.saved.set("links", JSON.stringify(links));
    this.stored = structuredClone(activities).map((one) => ({ ...one, order: this.next++ }));
  }

  private write(name: string) {
    this.writes += 1;
    if (this.writes === this.failOnWrite) throw new Error("fallo simulado");
    this.calls.push(name);
  }

  private find(id: string): Stored {
    const found = this.stored.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`Activity not found: ${id}`);
    return found;
  }

  private saved = new Map<string, string>();

  storage: Host["storage"] = {
    get: async (key) => this.saved.get(key) ?? null,
    set: async (key, value) => void this.saved.set(key, value),
  };

  accounts: Host["accounts"] = { getAll: async () => this.accountList };

  activities: Host["activities"] = {
    search: async (page, pageSize, filters, keyword) => {
      const types = filters.activityTypes as string[] | undefined;
      const accountIds = filters.accountIds as string[] | undefined;
      const text = (typeof keyword === "string" ? keyword : "").toLowerCase();
      const found = this.stored.filter(
        (one) =>
          (!types || types.includes(one.activityType)) &&
          (!accountIds || accountIds.includes(one.accountId)) &&
          (!text ||
            [one.comment, one.description].some((value) =>
              (value ?? "").toLowerCase().includes(text),
            )),
      );
      return {
        data: structuredClone(found.slice(page * pageSize, (page + 1) * pageSize)),
        meta: { totalRowCount: found.length },
      };
    },

    create: async (input) => {
      this.write(`create ${input.activityType}`);
      const target = this.accountList.find(({ id }) => id === input.accountId);
      if (!target) throw new Error("Account not found");

      if (input.activityType === "FEE" && (input.asset || input.fee || input.tax))
        throw new Error("A commission of its own is only an amount");
      const isTrade = ["BUY", "SELL", "DIVIDEND"].includes(input.activityType);
      const { id: wantedId, symbol } = input.asset ?? {};
      // With a symbol, Wealthfolio creates the asset if it does not exist.
      const known =
        symbol && !wantedId
          ? { assetId: `activo-${symbol}`, assetSymbol: symbol, assetName: symbol }
          : this.stored.find(({ assetId }) => assetId && assetId === wantedId);
      if (isTrade && !known)
        throw new Error("Asset-backed activities need either asset_id or symbol");

      const quantity = Number(input.quantity ?? 0);
      const price = Number(input.unitPrice ?? 0);
      const fee = Number(input.fee ?? 0);
      const tax = Number(input.tax ?? 0);
      if (input.activityType === "BUY" || input.activityType === "SELL") {
        const sign = input.activityType === "BUY" ? 1 : -1;
        const expected = quantity * price + sign * (fee + tax);
        // Wealthfolio would save it "to review".
        if (Math.abs(expected - Number(input.amount)) > 0.005 + 1e-9)
          throw new Error(`Needs review: ${input.amount} ≠ ${expected}`);
      }

      const metadata = parse(input.metadata);
      const lines = (metadata.charges ?? []) as { category: string; amount: string }[];
      if (lines.length > 0) {
        for (const [category, total] of [
          ["fee", fee],
          ["tax", tax],
        ] as const) {
          const sum = lines
            .filter((line) => line.category === category)
            .reduce((all, line) => all + cents(line.amount), 0);
          if (sum !== cents(total)) throw new Error(`${category} lines must add up to the total`);
        }
      }

      const created = {
        id: `nuevo-${this.next}`,
        order: this.next++,
        accountId: target.id,
        accountName: target.name,
        activityType: input.activityType,
        date: new Date(input.activityDate).toISOString(),
        amount: String(input.amount),
        quantity: input.quantity == null ? null : String(input.quantity),
        unitPrice: input.unitPrice == null ? null : String(input.unitPrice),
        fee: input.fee == null ? null : String(input.fee),
        tax: input.tax == null ? null : String(input.tax),
        currency: input.currency,
        description: input.description,
        comment: input.comment,
        assetId: known?.assetId ?? "",
        assetSymbol: known?.assetSymbol ?? "",
        assetName: known?.assetName,
        metadata,
      } as unknown as Stored;
      // Only the day counts, not the time.
      const key = (one: ActivityDetails) =>
        [
          one.accountId,
          one.activityType,
          one.date.slice(0, 10),
          one.assetId,
          Number(one.quantity ?? 0),
          Number(one.unitPrice ?? 0),
          Number(one.amount),
          one.description ?? one.comment ?? "",
          Number(one.fee ?? 0),
        ].join("|");
      if (this.stored.some((one) => key(one) === key(created)))
        throw new Error("Duplicate activity");
      this.stored.push(created);
      return { id: created.id } as never;
    },

    update: async (input) => {
      this.write(`update ${input.activityType}`);
      const found = this.find(input.id);
      found.activityType = input.activityType as Stored["activityType"];
      found.date = new Date(input.activityDate).toISOString();
      if (input.comment !== undefined) found.comment = input.comment ?? undefined;
      return { id: found.id } as never;
    },

    linkTransfer: async (first, second) => {
      this.write("link");
      const pair = [this.find(first), this.find(second)];
      const types = pair.map(({ activityType }) => activityType).sort();
      if (types.join() !== "TRANSFER_IN,TRANSFER_OUT")
        throw new Error("Linking requires one TRANSFER_IN and one TRANSFER_OUT activity");
      if (pair[0].accountId === pair[1].accountId) throw new Error("Same-account transfer links");
      if (pair.some(({ group }) => group !== undefined)) throw new Error("Already linked");
      const group = `grupo-${this.next++}`;
      for (const one of pair) {
        one.group = group;
        one.metadata = { ...parse(one.metadata), flow: { is_external: false } };
      }
      return pair as never;
    },
  };

  /** Units held in an account after each purchase, sale or redemption. */
  heldSteps(owner: Account): number[] {
    let held = 0;
    return this.stored
      .filter(({ accountId }) => accountId === owner.id)
      .filter(({ activityType }) => ["BUY", "SELL"].includes(activityType))
      .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)
      .map(({ activityType, quantity }) => {
        held += (activityType === "BUY" ? 1 : -1) * Number(quantity);
        return held;
      });
  }

  sum(type: string, field: "amount" | "fee" = "amount"): number {
    const found = this.stored.filter(({ activityType }) => activityType === type);
    return found.reduce((total, one) => total + cents(one[field]), 0) / 100;
  }

  /** Cash of the portfolio after each activity, in cents, in Wealthfolio's order. */
  cashSteps(portfolio = PORTFOLIO): number[] {
    let cash = 0;
    return this.stored
      .filter(({ accountId, amount }) => accountId === portfolio.id && amount !== null)
      .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)
      .map(({ activityType, amount }) => {
        cash += (["BUY", "FEE", "TRANSFER_OUT"].includes(activityType) ? -1 : 1) * cents(amount);
        return cash;
      });
  }
}
