// What the public pages for services and rentals share: the look of the business, small pieces of forms, and finding a page by its address.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { tx, type Q, type Scope } from '../db.ts';
import { esc } from '../draw.ts';
import { locale, type At } from '../fill.ts';
import { Fail, fail } from '../http.ts';
import { notice } from '../pages.ts';
import { frame, lookOf, sumRows, sumsHtml } from '../pay/pages.ts';
import type { quote } from '../pay/money.ts';
import { active, html, placeOf } from '../routes/public.ts';
import { t } from '../words.ts';

export const wordsIn = (lang: string) => (s: string) => t(lang, s);
export const day = (d: string, l: string) => new Intl.DateTimeFormat(l, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(d));
const CSS = `<style>.sl{gap:22px;margin-top:18px}.sl fieldset{display:block;width:100%;min-width:0;box-sizing:border-box}.sl fieldset,.who{border:0;padding:0;margin:0}.sl legend{font-weight:700;font-size:18px;margin-bottom:8px}.sv{width:100%;box-sizing:border-box;border:1px solid var(--ln);border-radius:12px;margin-bottom:10px;overflow:hidden}.sv label{display:flex;gap:12px;align-items:flex-start;padding:14px 16px;cursor:pointer}.sv label+label{border-top:1px solid var(--ln);background:#f8f9fc;padding-block:10px;padding-inline-start:44px}.sv input{width:20px;height:20px;margin-top:2px;flex:none;accent-color:var(--c)}.sv label>span{flex:1;min-width:0;overflow-wrap:anywhere}.sv strong{white-space:nowrap}.pick{margin:20px 0;border-block:1px solid var(--ln)}.pick li{display:flex;gap:14px;padding:9px 0}.pick li>:first-child{flex:1;overflow-wrap:anywhere}.pick li+li{border-top:1px solid var(--ln)}.who{display:flex;gap:10px;align-items:flex-end;margin-bottom:18px}.who .f{flex:1;min-width:0}select{width:100%;min-height:48px;padding:10px 13px;border:1.5px solid #8d93a8;border-radius:9px;background:#fff;color:inherit;font:inherit}.wk{display:flex;justify-content:space-between;margin-bottom:14px}.dy{margin-bottom:22px}.dy>div{display:flex;flex-wrap:wrap;gap:8px}.tm{display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border:1.5px solid var(--ln);border-radius:9px;font-weight:600;text-decoration:none;color:var(--ink)}.tm:hover,.tm:focus-visible{border-color:var(--c);color:var(--c)}.hp{position:absolute!important;inset-inline-start:-9999px;width:1px!important;height:1px}.go.soft{background:#fff;color:var(--ink);border:1.5px solid #8d93a8}.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px}.pay+p,.go+p{margin-top:16px}.t+form{margin-top:22px}</style>`;
export async function frameOf(q: Q, a: At) {
  const L = await lookOf(q, a), w = wordsIn(L.lang); return { ...L, locale: locale(L.lang), draw: (title: string, body: string) => frame(L, title, CSS + body), ways: (l: string[]) => l.length > 1 ? `<fieldset class="ways"><legend>${esc(w('How do you want to pay?'))}</legend>${l.map((x, i) => `<label><input type="radio" name="provider" value="${x}"${i ? '' : ' checked'}><span>${esc(x === 'Stripe' ? w('Card and more') : 'PayPal')}</span></label>`).join('')}</fieldset>` : '' };
}
export const sums = (L: { lang: string }, C: string, s: Awaited<ReturnType<typeof quote>>) => sumsHtml(sumRows(wordsIn(L.lang), L.lang, C, s));
export const hidden = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
export const input = (label: string, name: string, o: { type?: string; need?: boolean; v?: string; auto?: string; area?: boolean; min?: string; max?: string; hint?: string } = {}) => `<label class="f"><span>${esc(label)}</span>${o.area ? `<textarea name="${name}" rows="3">${esc(o.v || '')}</textarea>` : `<input name="${name}" type="${o.type || 'text'}"${o.need ? ' required' : ''} value="${esc(o.v || '')}"${o.auto ? ` autocomplete="${o.auto}"` : ''}${o.min ? ` min="${esc(o.min)}"` : ''}${o.max ? ` max="${esc(o.max)}"` : ''}>`}${o.hint ? `<small>${esc(o.hint)}</small>` : ''}</label>`;
/** The row behind an address, also when the page is opened on a client's own address. */
export async function open(r: FastifyRequest, table: 'calendars' | 'rentals', where: string) {
  const s = await placeOf(r), slug = String((r.params as any).slug).toLowerCase(); if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(slug)) return fail(404, 'Not found');
  const x = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one(`select id, account_id from ${table} where agency_id = $1 and slug = $2 and ${where} and ($3::uuid is null or account_id = $3)`, [s.agency.id, slug, s.kind === 'pages' ? s.account : null])); if (!x) return fail(404, 'Not found');
  const at: At = { agency: s.agency.id, account: x.account_id }; await active(at); return { id: x.id as string, at, scope: { scope: 'account', ...at } as Scope };
}
export async function page(p: FastifyReply, f: () => Promise<string | null>) { const none = () => html(p, notice('en', 'This page does not exist', 'The address may be wrong, or the page is closed.'), 404); try { const s = await f(); return s ? html(p.header('cache-control', 'no-store'), s) : none() } catch (e) { if (e instanceof Fail && e.status === 404) return none(); throw e } }
