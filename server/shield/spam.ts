// Answers, chats and reviews that look like advertising by a robot. They are put aside before a contact is made and before anything starts. One click sends them through again.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { sign, unsign } from '../crypto.ts';
import { tx } from '../db.ts';
import { isId, limit, site } from '../http.ts';
import { active, isKnown, Recent, S, tally } from './core.ts';

/** Programs that are only used to send advertising or to copy websites. */
const SENDERS = /xrumer|gsa ser|scrapebox|semalt|zennoposter|python-requests|scrapy|libwww-perl|masscan|zgrab|nikto|sqlmap|dotbot|petalbot|bytespider|mj12bot/i;
const LINK = /(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi, CODE = /\[(?:url|link)[=\]]|<a\s[^>]*href/i, SELL = /\b(viagra|cialis|casino online|online casino|porn|xxx|escort|backlinks?|guest post|crypto investment|payday loan|replica watches|seo services? (?:offer|package)|rank(?:ing)? (?:on|in) (?:the )?(?:first|top) page|buy followers)\b/i;
export const texts = (v: unknown, deep = 0, l: [string, string][] = [], k = ''): [string, string][] => { if (typeof v === 'string') { if (v.trim()) l.push([k, v]) } else if (v && typeof v === 'object' && deep < 5) for (const [x, y] of Object.entries(v)) if (x !== 'files' && l.length < 300) texts(y, deep + 1, l, x); return l };
const NAMED = 'A web address in place of a name', seen = new Recent(3600_000);
/** Why something looks like advertising. A single web address as an answer is normal: many forms ask for one. */
export function smell(l: [string, string][], agent: string): string[] {
  const why = new Set<string>(); if (SENDERS.test(agent)) why.add('Sent by a program for advertising'); let links = 0;
  for (const [k, v] of l) { const m = v.match(LINK) || [], only = m.length === 1 && v.trim() === m[0]; if (!only) links += new Set(m).size; if (CODE.test(v)) why.add('Has links written as code'); if (/^(name|full_?name|first|last)$/i.test(k) && m.length) why.add(NAMED); if (SELL.test(v) && m.length) why.add('Typical advertising with a link') }
  if (links >= 4) why.add('Has many links'); return [...why];
}
/** Which answers of a form ask for the name. The questions have made-up keys, so the form has to say it. */
const names = async (r: FastifyRequest, path: string, l: [string, string][]) => { const x = l.filter(([, v]) => v.length < 300 && (v.match(LINK) || []).length), m = /^\/api\/public\/form\/([a-z0-9-]{1,81})$/i.exec(path), s = x.length && m ? await site(r).catch(() => null) : null; if (!s || s.kind === 'platform') return false; const d = await tx({ scope: 'agency', agency: s.agency.id }, q => q.one('select live from forms where slug = $1', [m![1]!.toLowerCase()])), f = new Set((d?.live?.pages || []).flatMap((p: any) => p.f || []).filter((f: any) => f.t === 'name' || /^(name|first|last)$/.test(f.map)).map((f: any) => f.id)); return x.some(([k]) => f.has(k)) };
/** The same long text again and again, whoever it goes to. */
const again = (l: [string, string][]) => { for (const [, v] of l) if (v.length > 60 && /https?:|www\./i.test(v) && seen.add(createHash('sha256').update(v.toLowerCase().replace(/\s+/g, ' ')).digest('base64url')) > 3) return true; return false };
const KINDS: [RegExp, 'Form' | 'Chat' | 'Review'][] = [[/^\/api\/public\/form\/([a-z0-9-]{1,81})$/i, 'Form'], [/^\/api\/public\/page\/([0-9a-f-]{36})\/\d+\/[^/]+$/i, 'Form'], [/^\/api\/public\/chat\/([a-z0-9]{24})$/i, 'Chat'], [/^\/r\/([a-z0-9-]{1,81})$/i, 'Review']];
export const spamOn = (agency: string) => S.agencies.get(agency)?.spam ?? S.set.spam;

async function whose(r: FastifyRequest, path: string) {
  const s = await site(r).catch(() => null); if (!s || s.kind === 'platform') return null; const agency = s.agency.id; for (const [re, kind] of KINDS) { const m = re.exec(path); if (!m) continue; const k = m[1]!.toLowerCase();
    const x = kind === 'Chat' ? await tx({ scope: 'auth' }, q => q.one('select account_id, url as name from sites where key = $1 and agency_id = $2', [k, agency])) : await tx({ scope: 'agency', agency }, async q => kind === 'Review' ? await q.one('select account_id, null as name from grow_settings where review_slug = $1', [k]) : isId(k) ? await q.one('select account_id, name from designs where id = $1', [k]) : await q.one('select account_id, name from forms where slug = $1', [k]));
    if (!x || (s.kind === 'pages' && s.account !== x.account_id)) return null; return { kind, agency, account: x.account_id as string, title: String(x.name || '').slice(0, 200) } } return null;
}
export function spam(app: FastifyInstance) {
  app.addHook('preHandler', async (r, p) => {
    if (!active() || r.method !== 'POST' || isKnown(r) || !KINDS.some(([re]) => re.test(r.url.split('?')[0]!))) return; const back = r.headers['x-shield-back']; if (back) { try { if (unsign(String(back))?.b) return } catch {} }
    const b = r.body as any; if (!b || typeof b !== 'object' || Buffer.isBuffer(b)) return; const l = texts(b.answers || (b.text !== undefined ? { name: b.name, text: b.text, way: b.way } : b)), why = smell(l, String(r.headers['user-agent'] || '')); const path = r.url.split('?')[0]!; if (again(l)) why.push('The same text came many times'); if (!why.includes(NAMED) && await names(r, path, l)) why.unshift(NAMED); if (!why.length) return;
    const x = await whose(r, path); if (!x || !spamOn(x.agency)) return; await limit('spam:' + x.account, 300, 60);
    // Large files are not kept, only what was written.
    const files = JSON.stringify(b.files || []).length, keep = files > 3e6 ? { ...b, files: undefined } : b; delete keep._shield; delete keep._captcha;
    await tx({ scope: 'account', agency: x.agency, account: x.account }, q => q.all('insert into shield_spam (agency_id, account_id, kind, title, body, reasons, request, ip) values ($1, $2, $3, $4, $5, $6, $7, $8)', [x.agency, x.account, x.kind, x.title, l.map(y => y[1]).join('\n').replace(/\0/g, '').slice(0, 4000), why, JSON.stringify({ url: r.url, host: r.headers.host, type: 'application/json', agent: r.headers['user-agent'] || '', lang: r.headers['accept-language'] || '', visitor: r.headers['x-visitor'] || '', body: keep }).replace(/\\u0000/g, ''), r.ip]));
    tally(x.agency, 'spam', r.ip);
    // The sender learns nothing. A person who was held back by mistake sees that it arrived, and it did.
    if (x.kind === 'Chat') return p.send({ items: [{ id: b.id, us: false, x: String(b.text || '').slice(0, 4000), at: new Date().toISOString() }], busy: false, ai: null });
    if (x.kind === 'Review') return p.redirect(path, 303); return p.send({ msg: '' });
  });
}
/** Sends one through as if it had just come in: the contact is made and the automations start. */
export async function bringBack(app: FastifyInstance, at: { agency: string; account: string }, i: string, who: string) {
  const scope = { scope: 'account', ...at } as const, x = await tx(scope, q => q.one(`update shield_spam set state = 'Working', done_at = now() where id = $1 and (state = 'Waiting' or (state = 'Working' and done_at < now() - interval '2 minutes')) returning *`, [i])); if (!x) return null; const q0 = x.request;
  const h: Record<string, string> = { host: q0.host, origin: `https://${q0.host}`, 'x-nexus': '1', 'content-type': q0.type, 'user-agent': q0.agent, 'accept-language': q0.lang || 'en', 'x-shield-back': sign({ b: i }, 60_000), ...(q0.visitor ? { 'x-visitor': q0.visitor } : {}) };
  let r; try { r = await app.inject({ method: 'POST', url: q0.url, headers: h, payload: q0.body, remoteAddress: x.ip || '127.0.0.1' }) } catch { r = null } const ok = !!r && r.statusCode < 400;
  await tx(scope, q => q.all(`update shield_spam set state = $2, done_by = $3 where id = $1`, [i, ok ? 'Brought back' : 'Waiting', who])); let error = ''; if (!ok) try { error = r!.json().error } catch {} return { ok, error };
}
