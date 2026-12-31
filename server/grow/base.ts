// What all parts of marketing and reputation share: settings, which page or account of a connection is used, money in the smallest unit.
import { connection, type Use } from '../connections.ts';
import { tx, type Q, type Scope } from '../db.ts';
import { OutError } from '../out.ts';
import { fail } from '../http.ts';

export type At = { agency: string; account: string };
export const SYS: Scope = { scope: 'system' };
export const inside = (at: At): Scope => ({ scope: 'account', agency: at.agency, account: at.account });
export const atOf = (r: { agency_id: string; account_id: string }): At => ({ agency: r.agency_id, account: r.account_id });

export const FIRST = {
  social: { approve: false, slots: [] as [number, string][] },
  ads: {}, seo: { url: '', every: false }, facts: { name: '', address: '', phone: '', website: '', week: {} as Record<string, [string, string][]>, seeded: false }, gbp: {} as any, picks: {} as Record<string, string>,
  reviews: { mode: 'suggest', wait: 4, tone: 'Warm', footer: '', since: null as string | null, read: false, alert: 'low2', who: [] as string[], task: false, call: false, page: true, google: '', facebook: '', hello: '', remind: 3, message: 'Hi {{first_name}}, how was your visit? {{review_link}}' },
  program: { on: false, levels: [1500, 0, 0], days: 90, again: true, codes: false, off: 1000, own: true, clicks: true, hold: 30, join: 'ask', min: 5000, every: 'month', rules: '', url: '' },
};
export type Conf = typeof FIRST & { review_slug: string | null; partner_slug: string | null };
const mix = (r: any): Conf => ({ review_slug: r?.review_slug || null, partner_slug: r?.partner_slug || null, ...Object.fromEntries(Object.entries(FIRST).map(([k, v]) => [k, { ...v, ...r?.[k] }])) }) as Conf;
export const conf = async (q: Q): Promise<Conf> => mix(await q.one('select * from grow_settings limit 1'));
export async function put(q: Q, at: At, key: keyof typeof FIRST, v: object) { await q.all(`insert into grow_settings (agency_id, account_id, ${key}) values ($1, $2, $3) on conflict (account_id) do update set ${key} = grow_settings.${key} || excluded.${key}`, [at.agency, at.account, JSON.stringify(v)]) }
/** The short address of the review page or the partner page. Made from the name when it is needed first. */
export async function slugFor(q: Q, at: At, col: 'review_slug' | 'partner_slug', name: string) {
  const s = (await conf(q))[col]; if (s) return s; const base = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'page';
  for (let i = 0; i < 6; i++) { await q.all('savepoint slug'); try { const r = await q.one(`insert into grow_settings (agency_id, account_id, ${col}) values ($1, $2, $3) on conflict (account_id) do update set ${col} = coalesce(grow_settings.${col}, excluded.${col}) returning ${col} as s`, [at.agency, at.account, i ? `${base}-${Math.random().toString(36).slice(2, 6)}` : base]); return r!.s as string } catch (e: any) { if (e.code !== '23505') throw e; await q.all('rollback to savepoint slug') } }
  return fail(409, 'This address is already used');
}

/** One login can hold several pages or accounts. This says where they stand and which one is used. */
export const SOURCES: Record<string, { kind: string; list: (c: any) => { id: string; name: string; [k: string]: any }[] }> = {
  facebook: { kind: 'gr_facebook', list: c => c.pages || [] },
  instagram: { kind: 'gr_facebook', list: c => (c.pages || []).filter((p: any) => p.ig).map((p: any) => ({ id: p.ig, name: p.ig_name || p.name, page: p.id })) },
  linkedin: { kind: 'gr_linkedin', list: c => c.orgs || [] },
  google: { kind: 'gr_business', list: c => c.places || [] },
  youtube: { kind: 'gr_youtube', list: c => c.channels || [] },
  tiktok: { kind: 'gr_tiktok', list: c => c.me ? [c.me] : [] },
  x: { kind: 'gr_x', list: c => c.me ? [c.me] : [] },
  threads: { kind: 'gr_threads', list: c => c.me ? [c.me] : [] },
  bluesky: { kind: 'gr_bluesky', list: c => c.me ? [c.me] : [] },
  pinterest: { kind: 'gr_pinterest', list: c => c.boards || [] },
  googleads: { kind: 'gr_googleads', list: c => c.accounts || [] },
  metaads: { kind: 'gr_metaads', list: c => c.accounts || [] },
  linkedinads: { kind: 'gr_linkedinads', list: c => c.accounts || [] },
  search: { kind: 'gr_search', list: c => c.sites || [] },
};
export type Pick = { u: Use; it: { id: string; name: string; [k: string]: any } };
/** The connection for this and the page that was chosen. With one page nobody has to choose. */
export async function pick(at: At, key: string): Promise<Pick | null> {
  const s = SOURCES[key]!, u = await connection(at, s.kind); if (!u) return null; const l = s.list(u.config), want = (await tx(inside(at), conf)).picks[key], it = l.find(x => x.id === want) || (l.length === 1 ? l[0] : null); return it ? { u, it } : null;
}
export const need = async (at: At, key: string, what: string) => await pick(at, key) || fail(409, what);
/** For the screens: what each connection offers and what is chosen. */
export async function choices(q: Q, keys: string[]) {
  const c = await conf(q), rows = await q.all('select kind, config, error from connections where kind = any($1) order by created_at', [keys.map(k => SOURCES[k]!.kind)]);
  return Object.fromEntries(keys.map(k => { const r = rows.find(x => x.kind === SOURCES[k]!.kind), l = r ? SOURCES[k]!.list(r.config).map(x => ({ id: x.id, name: x.name })) : [], id = l.find(x => x.id === c.picks[k])?.id || (l.length === 1 ? l[0]!.id : null); return [k, { on: !!r, list: l, id, error: r?.error || null }] }));
}

export const digits = (cur: string) => { try { return new Intl.NumberFormat('en', { style: 'currency', currency: cur }).resolvedOptions().maximumFractionDigits ?? 2 } catch { return 2 } };
/** 12.34 → 1234 for US dollars. */
export const minor = (v: unknown, cur: string) => Math.round((Number(v) || 0) * 10 ** digits(cur));
export const major = (v: number, cur: string) => (v / 10 ** digits(cur)).toFixed(digits(cur));
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86400_000));
export const web = (v: unknown, name = 'url') => { let s = String(v || '').trim(); if (s && !/^[a-z]+:/i.test(s)) s = 'https://' + s; try { const u = new URL(s); if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.') || s.length > 1000 || u.username) throw 0; return u.href } catch { return fail(400, 'Enter a full web address', name) } };
export const sorry = (e: unknown) => e instanceof OutError || e instanceof Error ? e.message.slice(0, 300) : 'Something went wrong on the server. Try again.';
/** An error of an outside service becomes a sentence on the screen instead of a broken page. */
export const say = async <T>(p: Promise<T>): Promise<T> => { try { return await p } catch (e) { if (e instanceof OutError) return fail(409, e.message); throw e } };
export { mix };
