// The chat on a client's website. The window is a page of ours inside a frame; it asks every few seconds whether there is something new. No login: a visitor is known only by a secret in their own browser.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sha, token } from '../crypto.ts';
import { tx } from '../db.ts';
import { esc } from '../draw.ts';
import { homeOf, locale, rtl } from '../fill.ts';
import { fail, isId, limit, site } from '../http.ts';
import { agentOn, heard, soon } from '../ai/chat.ts';
import { clean, personFor, receive } from '../talk.ts';
import { langOf, t } from '../words.ts';
import { saw } from '../report/settings.ts';

/** The words in the chat window, in the language of the business. */
const SAY = ['Write a message', 'Send', 'Close', 'Your name', 'Email or phone', 'Start the chat', 'You are writing with an AI assistant. A person can take over at any time.', 'We answer as soon as we can.', 'Somebody is writing', 'The message was not sent. Try again.', 'Too many tries. Wait a few minutes and try again.', 'Hello! How can we help you?', 'Please enter an email address or a phone number.', 'Chat with us', 'Assistant', 'Team', 'There is no connection. Try again in a moment.'];
const siteBy = async (r: FastifyRequest) => {
  const k = String((r.params as any).key), s = await site(r); if (s.kind !== 'agency' || s.agency.status !== 'Active' || !/^[a-z0-9]{24}$/.test(k)) return fail(404, 'Not found');
  const x = await tx({ scope: 'auth' }, q => q.one(`select s.id, s.agency_id, s.account_id, s.config from sites s join accounts a on a.id = s.account_id and a.status = 'Active' where s.key = $1 and s.agency_id = $2`, [k, s.agency.id])); if (!x || !x.config.chat?.on) return fail(404, 'Not found');
  const at = { agency: x.agency_id as string, account: x.account_id as string }; return { id: x.id as string, at, conf: x.config, scope: { scope: 'account', ...at } as const };
};
type S = Awaited<ReturnType<typeof siteBy>>;
const visitor = async (s: S, k: unknown) => typeof k === 'string' && /^[\w-]{43}$/.test(k) ? await tx({ scope: 'auth' }, q => q.one('select id, contact_id from chat_visitors where token = $1 and account_id = $2', [sha(k), s.at.account])) : null;
const mail = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
/** Only what was said in this window. Messages from other channels of the same person never appear here. */
const news = (s: S, v: { id: string }, after: unknown) => tx(s.scope, async q => {
  await q.all('update chat_visitors set seen_at = now() where id = $1', [v.id]); const since = typeof after === 'string' && !isNaN(Date.parse(after)) ? after : null;
  const l = await q.all(`select m.id, m.is_out as us, m.body as x, m.at, u.name as who, (select p.photo from pf_people p where p.user_id = m.user_id) as pic, m.auto is not null as ai from messages m left join users u on u.id = m.user_id where m.visitor_id = $1 and m.channel = 'Chat' and ($2::timestamptz is null or m.at > $2::timestamptz - interval '10 seconds') order by m.at desc, m.id limit 60`, [v.id, since]), a = await q.one(`select due_at is not null and due_at < now() + interval '10 seconds' as busy, status = 'On' as ai from ai_talks where visitor_id = $1`, [v.id]);
  return { items: l.reverse().map(m => ({ ...m, who: m.who ? String(m.who).split(/\s+/)[0] : null })), busy: !!a?.busy && !!a.ai, ai: a ? !!a.ai : null };
});

export default async function (app: FastifyInstance) {
  app.get('/chat/:key', async (r, p) => {
    const s = await siteBy(r), x = await tx(s.scope, async q => ({ h: await homeOf(q, s.at), a: await agentOn(q, 'Chat') })), lang = langOf(x.h.lang), c = s.conf, color = /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '#2f5bff', part = (i: number) => parseInt(color.slice(i, i + 2), 16), data = { key: (r.params as any).key, name: x.h.name, logo: x.h.look?.mark || x.h.look?.logo || '', bot: x.a ? { name: x.a.name, pic: x.a.live.pic || '' } : null, ai: !!x.a, ask: !!c.chat.ask, hello: c.chat.greeting || t(lang, 'Hello! How can we help you?'), loc: locale(lang), w: Object.fromEntries(SAY.map(w => [w, t(lang, w)])) };
    return p.type('text/html; charset=utf-8').header('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors *").removeHeader('x-frame-options').header('cache-control', 'no-cache')
      .send(`<!DOCTYPE html><html lang="${esc(locale(lang).split('-u-')[0])}"${rtl(lang) ? ' dir="rtl"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(x.h.name)}</title><link rel="stylesheet" href="/css/fonts.css"><link rel="stylesheet" href="/css/chat.css"><style>:root{--c:${color};--k:${part(1) * .299 + part(3) * .587 + part(5) * .114 > 150 ? '#0b0e18' : '#ffffff'}}</style></head><body><div id="chat"></div><script type="application/json" id="data">${JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '')}</script><script src="/js/chat.js"></script></body></html>`);
  });
  const P = '/api/public/chat/:key', key = (r: FastifyRequest) => r.headers['x-visitor'];
  app.get(P, async r => { const s = await siteBy(r), v = await visitor(s, key(r)); if (!v) return { items: [], busy: false, ai: null, fresh: true }; await limit('chatread:' + v.id, 1200, 15); return await news(s, v, (r.query as any).after) });
  app.post(P, async r => {
    const s = await siteBy(r), b = r.body as any, body = clean(b?.text, 4000).trim(), mark = isId(b?.id) ? b.id as string : fail(400, 'This request is not complete'); if (!body) fail(400, 'Write a message first', 'text'); let v = await visitor(s, key(r)), fresh = '';
    // A page full of messages costs money at the AI service, so one visitor and one address have a limit.
    await limit('chat:' + r.ip, 40, 10); if (v) await limit('chatter:' + v.id, 120, 1440); else await limit('chatnew:' + r.ip, 10, 60);
    const g = await tx(s.scope, async q => {
      if (!v) {
        const name = clean(b.name, 160).trim(), way = clean(b.way, 254).trim(), isMail = mail.test(way), phone = !isMail && way.replace(/\D/g, '').length > 6 ? way.slice(0, 40) : ''; if (s.conf.chat.ask && !isMail && !phone) fail(400, 'Please enter an email address or a phone number.', 'way');
        const contact = isMail || phone ? (await personFor(q, s.at, { email: isMail ? way.toLowerCase() : undefined, phone: phone || undefined, name, source: 'Website chat' }))! : (await q.one('insert into contacts (agency_id, account_id, name, source) values ($1, $2, $3, $4) returning id', [s.at.agency, s.at.account, name || 'Website visitor', 'Website chat']))!.id as string;
        fresh = token(); v = await q.one('insert into chat_visitors (agency_id, account_id, contact_id, token, site_id, page, lang) values ($1, $2, $3, $4, $5, $6, $7) returning id, contact_id', [s.at.agency, s.at.account, contact, sha(fresh), s.id, clean(b.page, 500) || null, langOf(b.lang)]); await saw(q, s.at, contact, 'chat', b.page, b.ref);
      } else await q.all('update chat_visitors set seen_at = now(), page = coalesce($2, page) where id = $1', [v.id, clean(b.page, 500) || null]);
      const m = await receive(q, s.at, { contact: v!.contact_id, channel: 'Chat', visitor: v!.id, body, provider: `chat:${v!.id}:${mark}` }); if (!m) return null; // pressed twice, or sent again after a broken connection
      return await heard(q, s.at, { contact: v!.contact_id, channel: 'Chat', visitor: v!.id });
    });
    if (g) soon(s.at, g); return { ...await news(s, v!, b.after), ...(fresh ? { token: fresh } : {}) };
  });
}
