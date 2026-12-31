// What the accounting programs have in common. ledger.ts decides what is sent; quickbooks.ts and xero.ts say it in the words of each program.
import { draw } from '../draw.ts';
import type { Out } from '../out.ts';
import type { Use } from '../connections.ts';

export type Person = { name: string; first: string; last: string; company?: string | null; email?: string | null; phone?: string | null };
/** net: without tax. qty * unit is always net, so a line can never disagree with itself. tax: the name of the tax here. */
export type Line = { name: string; about?: string; qty: number; unit: number; net: number; tax: number; taxed: boolean; item?: string | null; sku?: string | null };
/** One invoice, sale or credit. Amounts in the smallest unit. taxId: the tax there; empty means no tax. */
export type Paper = { number: string; date: string; due?: string | null; currency: string; customer: string; email?: string | null; lines: Line[]; tax: number; total: number; taxId?: string | null; noTax?: string | null; mark: string; note?: string };
export type Money = { customer: string; invoice: string; amount: number; currency: string; date: string; account: string; mark: string; ref?: string | null };
export type Good = { name: string; about?: string | null; sku?: string | null; price: number; currency: string; account: string; taxed: boolean };
/** Something that changed there. mark: our own sign, when it came from here. */
export type News = { kind: 'customer' | 'product' | 'invoice' | 'payment'; id: string; at: string; gone?: boolean; mark?: string | null; name?: string; first?: string; last?: string; company?: string | null; email?: string | null; phone?: string | null; sku?: string | null; price?: number; number?: string; total?: number; currency?: string; date?: string; method?: string | null; parts?: { invoice: string; amount: number }[] };
export type Lists = { name: string; country: string; currency: string; accounts: { id: string; name: string; k: 'income' | 'bank' }[]; /** For expenses: what they are booked on, and what they are paid from. */ spend?: { id: string; name: string; k: 'expense' | 'from' }[]; buys?: { id: string; name: string }[]; taxes: { id: string; name: string; rate?: number }[]; items: { id: string; name: string }[]; /** the program works out tax itself */ own?: boolean };
export type Books = { id: string; agency_id: string; account_id: string; kind: 'QuickBooks' | 'Xero'; connection_id: string | null; org: string; name: string; country: string | null; currency: string | null; sandbox: boolean; is_on: boolean; both: boolean; fresh: boolean; start_on: string; everybody: boolean; goods: boolean; map: Map_; cursor_at: Date | null; error: string | null };
export type Map_ = { income?: string; deposit?: string; deposits?: Record<string, string>; item?: string; taxes?: Record<string, string>; none?: string; line?: boolean; /** Expenses. other: the account for categories without one of their own. from: what was paid with. */ spend?: { on?: boolean; other?: string; cats?: Record<string, string>; from?: Record<string, string>; tax?: string; none?: string } };
/** Money that was spent. amount holds the tax. */
export type Spent = { supplier: string; day: string; amount: number; tax: number; currency: string; account: string; from: string; what: string; taxId?: string | null; mark: string };
export type Receipt = { name: string; type: string; data: Buffer };
export type Desk = { u: Use; b: Books };
export type Made = { id: string; extra?: object; /** what they made of it, when it can be compared */ total?: number };
export type Driver = {
  /** Can one line go without an item? */
  needsItem: boolean;
  lists(d: Desk): Promise<Lists>;
  /** People there who could be this one. */
  people(d: Desk, p: { email?: string | null; name?: string }): Promise<{ id: string; name: string; email: string | null }[]>;
  putPerson(d: Desk, p: Person, key: string, old?: { id: string; extra: any }): Promise<Made>;
  goods(d: Desk, g: { sku?: string | null; name: string }): Promise<{ id: string; extra?: object }[]>;
  putGood(d: Desk, g: Good, key: string, old?: { id: string; extra: any }): Promise<Made>;
  putInvoice(d: Desk, p: Paper, key: string, old?: { id: string; extra: any }): Promise<Made>;
  cancel(d: Desk, id: string, key: string): Promise<void>;
  putMoney(d: Desk, m: Money, key: string): Promise<Made>;
  /** Money that went back to the customer, with the credit that belongs to it. */
  putRefund(d: Desk, p: Paper, account: string, key: string, step: (made: Made) => Promise<unknown>, old?: { id: string; extra: any }): Promise<Made>;
  /** Looks for something that was sent before but whose answer never came. */
  find(d: Desk, kind: 'invoice' | 'payment' | 'credit', mark: string, o: { number?: string; customer: string }): Promise<Made | null>;
  /** The money is written as spent at once. old: the same expense from before; step keeps what is done so far. */
  putExpense(d: Desk, e: Spent, key: string, step: (made: Made) => Promise<unknown>, old?: { id: string; extra: any }): Promise<Made>;
  dropExpense(d: Desk, old: { id: string; extra: any }, key: string, step: (made: Made) => Promise<unknown>): Promise<void>;
  putReceipt(d: Desk, id: string, f: Receipt, key: string): Promise<void>;
  one(d: Desk, kind: string, id: string): Promise<News | null>;
  changes(d: Desk, since: Date): Promise<News[]>;
};
/** Why something did not work, and whether it can work later without anybody doing something. wait: seconds. */
export class Refused extends Error { again: boolean; wait: number; login: boolean; constructor(message: string, o: { again?: boolean; wait?: number; login?: boolean } = {}) { super(message); this.again = !!o.again; this.wait = o.wait || 0; this.login = !!o.login } }
export function answer(r: Out, say: string) {
  if (r.ok) return r.json; const w = Number(r.headers.get('retry-after')), m = say.slice(0, 400);
  if (r.status === 401) throw new Refused('The sign-in is not valid any more. Connect it again.', { again: true, wait: 3600, login: true });
  throw new Refused(m, { again: r.status === 429 || r.status >= 500, wait: w > 0 ? Math.min(w, 86400) : r.status === 429 ? 60 : 0 });
}
/** Splits an amount by weight. The parts always add up to it. */
export function share(total: number, w: number[]): number[] {
  const s = w.reduce((a, b) => a + b, 0); if (!w.length) return []; if (!s) return w.map((_, i) => i ? 0 : total); const x = w.map(v => total * v / s), n = x.map(Math.floor); let left = total - n.reduce((a, b) => a + b, 0);
  for (const i of x.map((v, i) => [v - n[i]!, i] as const).sort((a, b) => b[0] - a[0]).map(v => v[1])) { if (left-- <= 0) break; n[i]!++ } return n;
}
export const big = (n: number, c: string) => draw.mout(n, c), small = (v: unknown, c: string) => Math.round((Number(v) || 0) * 10 ** draw.mdec(c) + 1e-7);
export const cut = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
