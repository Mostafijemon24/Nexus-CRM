// Numbers that stand in one place only: an ad, a website or a flyer. Whoever calls one came from there.
import type { FastifyInstance } from 'fastify';
import { far } from '../agencies/guard.ts';
import { at as atOf, crud } from '../crud.ts';
import { tx, type Q } from '../db.ts';
import { account, fail, maybe, oneOf, text } from '../http.ts';
import { channel, type At } from '../talk.ts';
import { e164 } from '../twilio.ts';

type Source = { id: string; phone: string; name: string; kind: string; forward: string | null };
export const sourceFor = (q: Q, phone: string) => q.one<Source>('select id, phone, name, kind, forward from line_sources where phone = $1 and is_on', [phone]);
/** Written beside the visits of the website, so that the report on where contacts come from counts phone calls too. The same source counts once a day. */
export const touched = (q: Q, at: At, contact: string, kind: 'call' | 'text', s: Source) => q.all(`insert into rp_touches (agency_id, account_id, contact_id, kind, source, medium, class) select $1, $2, $3, $4, $5, $6, $7 where not exists (select 1 from rp_touches where contact_id = $3 and source = $5 and at > now() - interval '1 day')`, [at.agency, at.account, contact, kind, s.name, s.kind.toLowerCase(), s.kind === 'Ad' ? 'Paid' : 'Referral']);

const VISITORS = ['all', 'google_ads', 'google', 'facebook', 'instagram', 'bing', 'tag'] as const;
/** For the script on connected websites: which number is shown instead of which. */
export const swaps = async (q: Q) => (await q.all(`select phone, site_phone, visitors, word, shown from line_sources where is_on and swap and site_phone is not null order by visitors = 'all', created_at limit 30`)).map(x => ({ from: x.site_phone, to: x.phone, show: x.shown, who: x.visitors, word: String(x.word).toLowerCase() }));

export async function sourceRoutes(app: FastifyInstance) {
  crud(app, { path: 'line/sources', table: 'line_sources', what: 'a number for a source', own: 'all', need: 'admin', search: ['x.name', 'x.phone'], order: 'x.created_at', max: 300,
    read: async (b, q, c, old) => {
      const t = await channel(q, 'twilio'), n = await q.one('select phone from numbers where phone = $1', [String(b.phone || '')]); if (!t || !n) return fail(400, 'Choose one of your numbers', 'phone'); const raw = maybe(b.forward, 'forward', 40), forward = raw ? e164(raw, t.config.dial) || fail(400, 'Enter a full phone number with its country code', 'forward') : null, swap = !!b.swap, own = swap ? e164(b.site_phone, t.config.dial) || fail(400, 'Enter the number that stands on your website now', 'site_phone') : null;
      const away = forward && await far(q, c.agency.id, forward, 'calls'); if (away) fail(400, away, 'forward'); if (forward && await q.one('select 1 from numbers where phone = $1', [forward])) fail(400, 'This number is one of your own here. The call would come back to it.', 'forward'); const visitors = oneOf(b.visitors || 'all', VISITORS, 'the visitors');
      if (await q.one('select 1 from line_sources where phone = $1 and id is distinct from $2', [n.phone, old?.id || null])) fail(409, 'This number already belongs to a source', 'phone');
      return { phone: n.phone, name: text(b.name, 'a name', 80, 1, 'name'), kind: oneOf(b.kind, ['Ad', 'Website', 'Flyer', 'Other'], 'a kind'), forward, is_on: b.is_on !== false, swap, site_phone: own, visitors, word: visitors === 'tag' ? text(b.word, 'the word in the link', 80, 1, 'word') : '', shown: maybe(b.shown, 'shown', 40) || '', updated_at: new Date() };
    },
    extra: async q => ({ numbers: await q.all('select phone, label, voice, sms from numbers order by is_main desc, created_at'), sites: await q.all('select url from sites order by url') }) });
  /** What each number has brought. first: people whose very first contact with the business was this. */
  app.get('/api/accounts/:acc/line/report', async r => {
    const c = await account(r, 'admin'), days = [7, 30, 90, 365].includes(Number((r.query as any).days)) ? Number((r.query as any).days) : 30; return await tx(c.scope, async q => ({ days, rows: await q.all(`with m as (select ours, channel, status, coalesce(seconds, 0) as s, contact_id, at, not exists (select 1 from messages o where o.contact_id = x.contact_id and o.at < x.at) as first from messages x where channel in ('Call', 'SMS') and not is_out and extra->>'via' is null and at > now() - $1 * interval '1 day')
      select n.phone, n.label, s.name as source, s.kind, count(*) filter (where m.channel = 'Call')::int as calls, count(*) filter (where m.channel = 'Call' and m.status in ('Answered', 'In progress'))::int as answered, count(*) filter (where m.channel = 'Call' and m.status in ('Missed', 'Voicemail'))::int as missed, coalesce(sum(m.s) filter (where m.channel = 'Call'), 0)::int as talk, count(*) filter (where m.channel = 'SMS')::int as texts, count(distinct m.contact_id)::int as people, count(distinct m.contact_id) filter (where m.first)::int as fresh,
      (select count(*)::int from deals d where d.status = 'Won' and d.contact_id in (select contact_id from m z where z.ours = n.phone and z.first)) as won from numbers n left join line_sources s on s.phone = n.phone left join m on m.ours = n.phone group by n.phone, n.label, n.is_main, n.created_at, s.name, s.kind order by s.name is null, count(m.*) desc, n.is_main desc, n.created_at`, [days]) }));
  });
}
