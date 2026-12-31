// News on the phone of a customer: what stands in their profile, and signing up a device. Nothing is sent before the person chose it.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { tx } from '../db.ts';
import { esc } from '../draw.ts';
import { fail, id, limit, oneOf } from '../http.ts';
import { homeOf } from '../fill.ts';
import { opt } from '../agencies/guard.ts';
import { placeOf } from '../routes/public.ts';
import { member } from '../members/core.ts';
import { clientAppId, hashOf, KINDS, tryMember } from './push.ts';
import { isPoint, pushHost, vapid } from './webpush.ts';

/** Reads what a browser or an app says about itself. */
export function readDevice(b: any) {
  const kind = oneOf(b?.kind, ['web', 'fcm', 'apns'] as const, 'a kind of device');
  if (kind === 'web') { const address = String(b.endpoint || ''); if (!pushHost(address)) fail(400, 'This browser uses a push service that is not known here'); if (!isPoint(b.p256dh) || !/^[\w-]{22,24}$/.test(String(b.auth || ''))) fail(400, 'This device did not send its keys'); return { kind, address, p256dh: b.p256dh as string, auth: b.auth as string } }
  const address = String(b.token || ''); if (!(kind === 'apns' ? /^[0-9a-fA-F]{64,200}$/ : /^[\w:-]{20,400}$/).test(address)) fail(400, 'This device did not send its keys'); return { kind, address, p256dh: null, auth: null };
}
const kindsOf = (v: unknown) => { const l = Object.keys(KINDS).filter(k => Array.isArray(v) && v.includes(k)); return l.length ? l : fail(400, 'Choose what you want to hear about') };

/** The part of the profile. The script on the page fills in what this device can do. */
export const pushBox = (w: (s: string) => string, look: boolean) => {
  const T = { on: 'Notifications are on for this device.', off: 'Notifications are off on this device.', no: 'This browser cannot show notifications.', ios: 'On an iPhone this works after you have added this page to the home screen and opened it there.', blocked: 'Notifications are blocked for this page. Allow them in the settings of the browser.', sent: 'A test is on its way.', turnon: 'Turn on', save: 'Save' };
  return `<section class="mpc" data-push${Object.entries(T).map(([k, v]) => ` data-${k}="${esc(w(v))}"`).join('')}><h2>${esc(w('Notifications'))}</h2><p class="sub">${esc(w('Get a notification on this device. You can turn it off again at any time.'))}</p><form class="pay" data-pushform>${Object.entries(KINDS).map(([k, v]) => `<label class="ok1"><input type="checkbox" name="${k}" checked><span>${esc(w(v))}</span></label>`).join('')}<label class="ok1"><input type="checkbox" name="hide"><span>${esc(w('Do not show what it is about'))}</span></label><p class="sub" role="status" data-now></p><p class="bad" role="alert" hidden></p><div class="row"><button class="go"${look ? ' disabled' : ''} data-yes>${esc(w('Turn on'))}</button><button type="button" class="mpb" data-test hidden>${esc(w('Send a test'))}</button><button type="button" class="mpb" data-no hidden>${esc(w('Turn off'))}</button></div></form></section>`;
};

/** Added to the background script of the installed portal. */
export const PORTAL_SW = `self.addEventListener('push',e=>{let d={};try{d=e.data.json()}catch{}e.waitUntil(self.registration.showNotification(d.t||'',{body:d.b||'',tag:d.g,data:{u:d.u},lang:d.l,icon:self.registration.scope.replace(/\\/$/,'')+'/icon.svg'}))});
self.addEventListener('notificationclick',e=>{e.notification.close();const u=new URL(e.notification.data?.u||self.registration.scope,location.origin);if(u.origin!==location.origin)return;e.waitUntil(self.clients.matchAll({type:'window'}).then(l=>{const w=l.find(c=>c.url.startsWith(self.registration.scope));return w?w.focus().then(c=>c.navigate(u.href)):self.clients.openWindow(u.href)}))});`;

export function portalPush(app: FastifyInstance) {
  const P = '/api/public/portal/push', ask = async (r: FastifyRequest) => { const m = await member(r); await limit('member-push:' + m.member, 60, 60); return m };
  app.get(P, async r => { const m = await member(r); return { key: (await vapid()).pub, rows: await tx(m.scope, q => q.all('select id, kind, address, kinds, hide from mb_members where session = $1', [m.session])).then(l => l.map(({ address, ...x }) => ({ ...x, end: address.slice(-24) }))) } });
  app.post(P, async r => {
    const m = await ask(r), b = r.body as any, d = readDevice(b), kinds = kindsOf(b.kinds), s = await placeOf(r), topic = d.kind === 'web' ? null : await tx({ scope: 'auth' }, async q => { const i = (await opt(q, m.at.agency, 'mobile')).id; return i ? clientAppId(i, m.at.account) : null }); if (d.kind === 'apns' && !topic) fail(409, 'This app has no app ID yet');
    return await tx(m.scope, async q => {
      const base = s.kind === 'pages' ? '/portal' : `/portal/${(await q.one('select slug from member_settings limit 1'))?.slug || m.at.account}`, lang = (await homeOf(q, m.at)).lang; if ((await q.one('select count(*)::int as n from mb_members where contact_id = $1', [m.contact]))!.n >= 20) await q.all('delete from mb_members where id in (select id from mb_members where contact_id = $1 order by created_at limit 1)', [m.contact]);
      return await q.one(`insert into mb_members (agency_id, account_id, member_id, contact_id, session, kind, address, address_hash, p256dh, auth, topic, base, lang, kinds, hide) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) on conflict (account_id, address_hash) do update set member_id = excluded.member_id, contact_id = excluded.contact_id, session = excluded.session, p256dh = excluded.p256dh, auth = excluded.auth, base = excluded.base, lang = excluded.lang, kinds = excluded.kinds, hide = excluded.hide, agreed_at = now(), error = null returning id`, [m.at.agency, m.at.account, m.member, m.contact, m.session, d.kind, d.address, hashOf(d.address), d.p256dh, d.auth, topic, base, lang, kinds, b.hide === true]);
    });
  });
  app.post(P + '/:id/test', async r => { const m = await ask(r), d = await tx(m.scope, q => q.one<any>('select * from mb_members where id = $1 and contact_id = $2', [id((r.params as any).id), m.contact])); if (!d) return fail(404, 'Not found'); const n = await tx(m.scope, async q => (await homeOf(q, m.at)).name), x = await tryMember(d, m.at.agency, n); return x.ok ? {} : fail(409, x.why || 'This did not work') });
  app.delete(P + '/:id', async r => { const m = await ask(r); await tx(m.scope, q => q.all('delete from mb_members where id = $1 and contact_id = $2', [id((r.params as any).id), m.contact])); return {} });
}
