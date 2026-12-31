// What every shop outside has in common. shops.ts keeps it; shopify.ts and woo.ts read it from each program.
export type Door = { base: string; secret: any; app: string | null; currency: string; save: (secret: any) => Promise<void> };
export type SPerson = { there: string; name: string; email: string | null; phone: string | null; agreed: boolean | null; orders: number; spent: number };
export type SGood = { there: string; name: string; sku: string | null; price: number | null; currency: string; state: string; url: string | null; picture: string | null; stock: number | null };
export type SItem = { name: string; qty: number; price: number; sku?: string | null };
export type SOrder = { there: string; person: string | null; name: string; email: string | null; phone: string | null; number: string; currency: string; total: number; tax: number; shipping: number; discount: number; refunded: number; items: SItem[]; money: 'Open' | 'Paid' | 'Partly refunded' | 'Refunded' | 'Cancelled'; goods: 'To send' | 'Partly sent' | 'Sent'; tracking: { no: string; url: string | null; by: string | null }[]; came: { source?: string; medium?: string; campaign?: string }; test: boolean; url: string | null; placed: string; sent: string | null; changed: string; refunds: { there: string; amount: number; reason: string | null; at: string }[]; /** nobody paid for it yet, so it counts as a left cart */ unpaid?: boolean; agreed?: boolean | null };
export type SCart = { there: string; person: string | null; name: string; email: string | null; phone: string | null; currency: string; total: number; items: SItem[]; url: string | null; started: string; changed: string; bought: boolean };
export type Kind = 'goods' | 'people' | 'orders' | 'carts';
export type Page = { rows: any[]; next: string | null; /** what could not be read, although the rest could */ soft?: string };
export type ShopDriver = {
  check(d: Door): Promise<{ name: string; currency: string; domain?: string }>;
  page(d: Door, kind: Kind, from: string | null, since: Date | null): Promise<Page>;
  one(d: Door, kind: Kind, id: string): Promise<any | null>;
  /** Asks the shop to tell us at once. Works as often as you like. */
  hooks(d: Door, url: string): Promise<void>;
  unhook(d: Door, url: string): Promise<void>;
};
export const TOPICS: [string, Kind | null][] = [['orders', 'orders'], ['order', 'orders'], ['refunds', 'orders'], ['fulfillments', 'orders'], ['customers', 'people'], ['customer', 'people'], ['products', 'goods'], ['product', 'goods']];
export const line = (s: unknown, n = 200) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n), mailOf = (s: unknown) => { const m = String(s || '').trim().toLowerCase(); return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(m) ? m : null }, telOf = (s: unknown) => { const p = line(s, 40); return p.replace(/\D/g, '').length > 6 ? p : null };
