// The security screens: for the owner of the platform, for each agency its own part, and the list of suspected spam of an account.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { baseHost, config } from '../config.ts';
import { seal } from '../crypto.ts';
import { tx, type Q } from '../db.ts';
import { account, agency, audit, fail, id, limit, maybe, oneOf, platform, text } from '../http.ts';
import { canMail } from '../mail.ts';
import { saveOpt, whole } from '../agencies/base.ts';
import { opt } from '../agencies/guard.ts';
import { active, attack, calm, KINDS, letIn, now, refresh, S, settingsOf } from './core.ts';
import { CAPTCHAS } from './check.ts';
import { netOf, sawEdge, tidyNet, type Edge } from './net.ts';
import { bringBack } from './spam.ts';

const MODES = ['off', 'suspicious', 'always'] as const, SYS = { scope: 'system' } as const, YEAR = 86400_000 * 365;
type C = { me: any; scope: any; agency?: any; role?: string };
/** What is on and what is missing. to: the screen where it can be changed; act: a button on this screen. */
type Item = { k: string; ok: boolean; must: boolean; title: string; text: string; go?: string; act?: string; button?: string };

async function overview(r: FastifyRequest, c: C, q: Q, ag: string | null) {
  const zone = 'UTC', people = await q.all('select * from shield_people($1)', [ag]), set = ag ? await opt(q, ag, 'shield') : await settingsOf(q), days = (r.query as any)?.days === '7' ? 7 : 1;
  const mine = 'agency_id is not distinct from $1::uuid', sees = ag ? mine : '($1::uuid is null)';
  const hours = await q.all(`select date_trunc($2, hour, '${zone}') as at, kind, sum(n)::int as n from shield_hours where ${sees} and hour >= date_trunc($2, now(), '${zone}') - $3::interval group by 1, 2 order by 1`, [ag, days === 7 ? 'day' : 'hour', days === 7 ? '6 days' : '23 hours']);
  const last = (await q.one(`select level, status, finished_at, (select count(*) from backup_places p where p.level = b.level)::int as places from backups b where ${ag ? `level = 'agency' and agency_id = $1` : `level = 'platform' and $1::uuid is null`} and status = 'Completed' order by finished_at desc limit 1`, [ag]).catch(() => null));
  const key = await q.one(`select provider, client_id from app_keys where agency_id is not distinct from $1::uuid and provider in ('turnstile', 'hcaptcha', 'recaptcha')`, [ag]), at = S.attack.get(ag || ''), on = active();
  const allow = await q.all('select id, net::text as net, note, who, created_at from shield_allow where agency_id is not distinct from $1::uuid order by created_at desc', [ag]);
  const bans = await q.all(`select b.id, b.value, b.note, b.until, b.auto, b.level, b.hits, b.created_at${ag ? '' : ', (select name from agencies g where g.id = b.agency_id) as agency'} from blocked b where b.kind = 'IP address' and (b.until is null or b.until > now()) and ${ag ? 'b.agency_id = $1' : '$1::uuid is null'} order by b.created_at desc limit 300`, [ag]);
  const top = await q.all(`select ip, sum(n)::int as n, max(day)::text as day${ag ? '' : ', (array_agg(distinct (select name from agencies g where g.id = t.agency_id)))[1:3] as agencies'} from shield_tops t where ${sees} and day > current_date - $2::int group by ip order by n desc limit 20`, [ag, days]);
  const logins = await q.all(`select l.at, l.email, l.ip, l.agent${ag ? '' : ', (select name from agencies g where g.id = l.agency_id) as agency'} from shield_logins l where ${sees.replace('agency_id', 'l.agency_id')} and l.at > now() - $2 * interval '1 day' order by l.at desc limit 100`, [ag, days]);
  const two = people.filter((p: any) => p.two || p.keys > 0), without = people.filter((p: any) => !p.two && !p.keys), backup = !!last && Date.now() - +new Date(last.finished_at) < 3 * 86400_000, mode = set.mode || S.set.mode, list: Item[] = [];
  const add = (k: string, ok: boolean, must: boolean, title: string, text: string, more: Partial<Item> = {}) => list.push({ k, ok: !!ok, must, title, text, ...more });
  if (!ag) {
    add('on', on, true, 'The protection is running', 'Limits for requests, automatic blocks and the check for robots.', on ? {} : { text: 'It is turned off in the file .env. Take out the line SHIELD=off and restart.' });
    add('https', config.https, true, 'Encrypted connections', 'Passwords and data travel encrypted. This needs a domain that points to the server.', { go: 'p-subdomains', button: 'Open' });
  }
  const own = without.some((p: any) => p.id === c.me.id);
  add('me', !own, true, 'Two-step login for yourself', 'A guessed or stolen password alone is then worth nothing.', { go: 'me/security', button: 'Turn on' });
  add('all', !without.length, true, ag ? 'Two-step login for everybody in the team' : 'Two-step login for all owners', 'The list below shows who is missing.', ag ? { go: 'a-company', button: 'Require it' } : {});
  add('mode', mode !== 'off', true, 'Check for robots on public forms and logins', 'Visitors do not notice it. Their browser solves a small task by itself.', { act: 'sdset', button: 'Turn on' });
  add('auto', set.auto ?? S.set.auto, true, 'Protection that rises by itself during an attack', 'A short check page comes before the public pages for as long as it is needed.', { act: 'sdset', button: 'Turn on' });
  if (!ag) add('bans', set.bans, true, 'Automatic blocks', 'Addresses that guess passwords or look for weak spots are shut out for a while.', { act: 'sdset', button: 'Turn on' });
  add('spam', set.spam ?? S.set.spam, false, 'Advertising by robots is held back', 'It does not become a contact and starts no automation. One click brings an answer back.', { act: 'sdset', button: 'Turn on' });
  add('backup', backup, true, 'A backup from the last three days', 'After the worst case it is the only way back. Keep one copy outside of this server.', { go: ag ? 'a-backups' : 'p-backups', button: 'Open' });
  if (!ag) { const a = (await q.one(`select value from settings where key = 'alerts'`))?.value; add('mail', canMail(), true, 'The server can send emails', 'Without it nobody hears about an attack.', { go: 'p-providers', button: 'Open' }); add('alerts', !!a?.on, true, 'Alerts when something is wrong', 'You get an email when the server or a service stops.', { go: 'p-monitor', button: 'Open' }); add('edge', S.set.edge.kind !== 'none', false, 'Protection in front of the server', 'Only a large network in front can stop a very large flood. The free plan of Cloudflare is enough to begin with.', { act: 'sdedge', button: 'Set up' }) }
  if (ag) { const s = await opt(q, ag, 'security'); add('ips', !!s.ips?.length, false, 'Log in only from certain places', 'Useful when everybody works from fixed offices.', { go: 'a-company', button: 'Open' }) }
  return {
    on, days, list, kinds: KINDS, hours, logins, bans, top, allow, people: without, two: two.length, all: people.length, sessions: await q.all('select * from shield_open($1, $2)', [ag, baseHost]), mine: r.ip,
    set: { mode: set.mode || (ag ? '' : S.set.mode), auto: set.auto ?? S.set.auto, spam: set.spam ?? S.set.spam, ...(ag ? { above: S.set.mode } : { bans: set.bans, rate: set.rate }) }, attack: at && at.until > Date.now() ? { since: new Date(at.since), until: at.auto ? new Date(at.until) : null, auto: at.auto } : null,
    captcha: key ? { provider: key.provider, key: key.client_id } : null, captchas: Object.entries(CAPTCHAS).map(([k, v]) => [k, v.name]),
    ...(ag ? { above: (S.attack.get('')?.until || 0) > Date.now() } : { now: now(), edge: { kind: S.set.edge.kind, header: S.set.edge.header, nets: S.set.edge.nets.join('\n'), secret: !!S.set.edge.secret, seen: Date.now() - sawEdge.at < 86400_000, bare: Date.now() - sawEdge.bare < 3600_000, good: Date.now() - sawEdge.good < 3600_000 }, base: baseHost }),
  };
}

export async function shieldRoutes(app: FastifyInstance) {
  for (const level of ['platform', 'agency'] as const) {
    const B = `/api/${level}/shield`, ctx = async (r: FastifyRequest) => { const c: C = level === 'agency' ? await agency(r) : await platform(r); return { ...c, ag: level === 'agency' ? c.agency.id as string : null, log: (q: Q, did: string, what = '') => audit(q, r, c.me, did, what, level === 'agency' ? { agency: c.agency.id } : {}) } };
    app.get(B, async r => { const c = await ctx(r); if (active()) await refresh(); return await tx(c.scope, q => overview(r, c, q, c.ag)) });
    app.put(B, async r => {
      const c = await ctx(r), b = r.body as any; await tx(c.scope, async q => {
        const v = { mode: c.ag && !b?.mode ? undefined : oneOf(b?.mode, MODES, 'mode'), auto: b.auto === true, spam: b.spam === true };
        if (c.ag) await saveOpt(q, c.ag, 'shield', v); else { const had = (await q.one(`select value from settings where key = 'shield'`))?.value || {}; await put(q, { ...had, ...v, bans: b.bans === true, rate: whole(b.rate, 20, 5000, 60) }) } await c.log(q, 'Changed the protection');
      }); await refresh(); return {};
    });
    /** On until somebody turns it off again. */
    app.post(B + '/attack', async r => { const c = await ctx(r), on = (r.body as any)?.on === true; if (on) await attack(c.ag || '', { auto: false, ms: YEAR }); else await calm(c.ag || ''); await tx(c.scope, q => c.log(q, on ? 'Turned on the protection against an attack' : 'Turned off the protection against an attack')); return {} });
    app.post(B + '/allow', async r => {
      const c = await ctx(r), b = r.body as any, v = tidyNet(b?.net), big = v && Number(v.split('/')[1] ?? 128) < (v.includes(':') ? 32 : 16); if (!v) fail(400, 'Enter an IP address or a range such as 203.0.113.0/24', 'net'); if (big) fail(400, 'This range is too large. It would let in too many strangers.', 'net');
      await tx(c.scope, async q => { if ((await q.one('select count(*)::int as n from shield_allow where agency_id is not distinct from $1::uuid', [c.ag]))!.n >= 200) fail(409, 'The list is full'); if (!await q.one('insert into shield_allow (agency_id, net, note, who) values ($1, $2::cidr, $3, $4) on conflict do nothing returning id', [c.ag, v, maybe(b.note, 'note', 300), c.me.name])) fail(409, 'This is on the list already', 'net'); await c.log(q, 'Allowed an address', v) });
      if (!c.ag && !v.includes('/')) await letIn(netOf(v)); await refresh(); return {};
    });
    app.delete(B + '/allow/:id', async r => { const c = await ctx(r); await tx(c.scope, async q => { const x = await q.one('delete from shield_allow where id = $1 returning net::text as net', [id((r.params as any).id)]); if (!x) return fail(404, 'Not found'); await c.log(q, 'Took an address off the list of exceptions', x.net) }); await refresh(); return {} });
    app.delete(B + '/sessions/:id', async r => { const c = await ctx(r); await tx(c.scope, async q => { const x = await q.one('select shield_close($1, $2, $3) as who', [c.ag, id((r.params as any).id), baseHost]); if (!x?.who) return fail(404, 'Not found'); await c.log(q, 'Logged somebody out', x.who) }); return {} });
    app.put(B + '/captcha', async r => {
      const c = await ctx(r), b = r.body as any, p = oneOf(b?.provider, ['', ...Object.keys(CAPTCHAS)] as string[], 'a service'); await tx(c.scope, async q => {
        if (!p) await q.all(`delete from app_keys where provider in ('turnstile', 'hcaptcha', 'recaptcha') and agency_id is not distinct from $1::uuid`, [c.ag]); else {
          const key = text(b.key, 'the site key', 200, 10, 'key'); if (!/^[\w-]+$/.test(key)) fail(400, 'This is not a site key', 'key'); const secret = text(b.secret, 'the secret key', 300, 10, 'secret');
          await q.all(`delete from app_keys where provider in ('turnstile', 'hcaptcha', 'recaptcha') and agency_id is not distinct from $1::uuid`, [c.ag]); const x = (await q.one(`insert into app_keys (agency_id, provider, client_id, secret_enc) values ($1, $2, $3, '') returning id`, [c.ag, p, key]))!; await q.all('update app_keys set secret_enc = $2 where id = $1', [x.id, seal(secret, 'app:' + x.id)]);
        } await c.log(q, p ? 'Chose a service against robots' : 'Uses the own check against robots', p ? CAPTCHAS[p as keyof typeof CAPTCHAS].name : '');
      }); await refresh(); return {};
    });
  }
  const P = '/api/platform/shield', put = async (q: Q, v: object) => { await q.all(`insert into settings (key, value) values ('shield', $1) on conflict (key) do update set value = excluded.value`, [JSON.stringify(v)]) };
  app.delete(P + '/bans/:id', async r => { const c = await platform(r); await tx(c.scope, async q => { const b = await q.one(`delete from blocked where id = $1 and kind = 'IP address' returning value`, [id((r.params as any).id)]); if (!b) return fail(404, 'Not found'); await audit(q, r, c.me, 'Took an address off the list', b.value); S.bans.delete(netOf(b.value.replace(/\/64$/, ''))) }); await refresh(); return {} });
  app.put(P + '/edge', async r => {
    const c = await platform(r), b = r.body as any, kind = oneOf(b?.kind, ['none', 'cloudflare', 'other'] as const, 'a protection'), l = String(b.nets || '').split(/[\s,;]+/).filter(Boolean), bad = l.find(x => !tidyNet(x)); if (bad) fail(400, `This is not an address or a range: ${bad}`, 'nets'); if (l.length > 300) fail(400, 'The list is too long', 'nets');
    const header = kind === 'other' ? String(b.header || '').trim().toLowerCase() : '', word = String(b.secret || '').trim(); if (kind === 'other' && !/^[a-z][a-z0-9-]{2,60}$/.test(header)) fail(400, 'Enter the name of the header', 'header'); if (kind === 'other' && !l.length) fail(400, 'Enter the addresses of the protection, one on each line', 'nets'); if (kind !== 'none' && word && word.length < 16) fail(400, 'The secret word needs at least 16 characters', 'secret');
    await tx(c.scope, async q => { const had = (await q.one(`select value from settings where key = 'shield'`))?.value || {}; if (kind !== 'none' && !word && !had.edge?.secret) fail(400, 'Enter the secret word that you also entered there', 'secret'); const edge: Edge = { kind, header, nets: kind === 'none' ? [] : l.map(tidyNet), secret: kind === 'none' ? '' : word ? seal(word, 'shield-edge') : had.edge.secret }; await put(q, { ...had, edge }); await audit(q, r, c.me, 'Changed the protection in front of the server', kind) }); await refresh(); return {};
  });

  /* Suspected spam of an account */
  const A = '/api/accounts/:acc/spam';
  app.get(A, async r => { const c = await account(r), k = String((r.query as any).kind || ''); if (c.onlyMine) return { rows: [], n: 0, no: true }; return await tx(c.scope, async q => ({ rows: await q.all(`select id, kind, title, body, reasons, ip, state, created_at from shield_spam where state <> 'Brought back' and ($1 = '' or kind = $1) order by created_at desc limit 200`, [k]), n: (await q.one(`select count(*)::int as n from shield_spam where state <> 'Brought back' and ($1 = '' or kind = $1)`, [k]))!.n })) });
  app.post(A + '/:id/back', async r => { const c = await account(r); if (c.onlyMine) fail(403, 'You do not have access to this'); await limit('spam-back:' + c.account.id, 200, 10); const x = await bringBack(app, { agency: c.agency.id, account: c.account.id }, id((r.params as any).id), c.me.name); if (!x) return fail(404, 'Not found'); if (!x.ok) fail(409, x.error || 'It could not be brought back. The form may be offline.'); await tx(c.scope, q => audit(q, r, c.me, 'Brought back suspected spam', '', { agency: c.agency.id, account: c.account.id })); return {} });
  app.delete(A + '/:id', async r => { const c = await account(r); if (c.onlyMine) fail(403, 'You do not have access to this'); if (!await tx(c.scope, q => q.one('delete from shield_spam where id = $1 returning id', [id((r.params as any).id)]))) return fail(404, 'Not found'); return {} });
  app.delete(A, async r => { const c = await account(r, 'admin'); const l = await tx(c.scope, async q => { const l = await q.all(`delete from shield_spam where state = 'Waiting' returning id`); await audit(q, r, c.me, 'Deleted suspected spam', String(l.length), { agency: c.agency.id, account: c.account.id }); return l }); return { n: l.length } });
}
/** Once an hour: what is old goes away. */
export const tidy = () => tx(SYS, async q => {
  await q.all(`delete from shield_waits where at < now() - interval '1 day' and (until is null or until < now())`); await q.all('delete from shield_used where until < now()'); await q.all(`delete from shield_hours where hour < now() - interval '60 days'`); await q.all(`delete from shield_tops where day < current_date - 30`);
  await q.all(`delete from shield_logins where at < now() - interval '30 days'`); await q.all(`delete from shield_spam where created_at < now() - interval '30 days'`); await q.all(`delete from blocked where auto and until < now() - interval '8 days'`);
});
