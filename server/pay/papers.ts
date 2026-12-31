// Proposals and contracts that people sign on the screen. What was sent can no longer be changed, and every step is written down.
import { createHash } from 'node:crypto';
import { tx, type Q } from '../db.ts';
import { draw } from '../draw.ts';
import { email, fail, isId, maybe, text } from '../http.ts';
import { homeOf, merge, values, type At, type Home } from '../fill.ts';
import { deliver } from '../flows.ts';
import { clean, personFor } from '../talk.ts';
import { t } from '../words.ts';
import type { By } from '../meta/touch.ts';
import { signOf } from '../profile/person.ts';
import { acc, cleanDoc, cur, currencyOf, day, saveInvoice, sendInvoice, tell, type Doc } from './money.ts';

export const BLOCKS = ['Heading', 'Text', 'Picture', 'Logo', 'Line', 'Price table', 'Signature', 'Initials', 'Date', 'Text field', 'Tick box', 'Payment'] as const;
export const FILL = new Set(['Signature', 'Initials', 'Date', 'Text field', 'Tick box']);
export type Block = { id: string; t: typeof BLOCKS[number]; x?: string; who?: number; need?: boolean; src?: string; doc?: Doc };
export const cleanBody = (v: unknown, people: number): Block[] => (Array.isArray(v) ? v : []).slice(0, 200).map((b: any, i) => {
  if (!BLOCKS.includes(b?.t)) return fail(400, 'This part of the document is not known'); const o: Block = { id: /^[a-z0-9]{1,12}$/.test(b.id) ? b.id : 'b' + i, t: b.t };
  if (b.t === 'Heading') o.x = clean(b.x, 300); if (b.t === 'Text') o.x = draw.san(clean(b.x, 60000)); if (b.t === 'Picture') { if (b.src && !/^\/a\/[0-9a-f-]{36}$/.test(b.src)) fail(400, 'Choose a picture'); o.src = b.src || '' }
  if (b.t === 'Price table') o.doc = cleanDoc(b.doc); if (FILL.has(b.t)) { o.who = Math.min(Math.max(1, Math.floor(Number(b.who) || 1)), Math.max(1, people)); o.x = clean(b.x, 200); o.need = b.need !== false } return o;
});
export const priceOf = (body: Block[]) => body.filter(b => b.t === 'Price table').reduce((n, b) => n + draw.msums(b.doc).total, 0);
const print = (d: any, l: any[]) => createHash('sha256').update(JSON.stringify([d.name, d.body, d.currency, d.total, l.map(s => [s.n, s.name, s.email])])).digest('hex');
export const note = (q: Q, id: string, what: string, who: string, ip?: string | null) => q.all('update documents set log = log || $2::jsonb, updated_at = now() where id = $1', [id, JSON.stringify([{ at: new Date().toISOString(), what, who: who.slice(0, 160), ip: ip || null }])]);
export const signersOf = (q: Q, id: string) => q.all('select id, n, contact_id, name, email, phone, code, status, answers, sign_name, drawing, host(ip) as ip, agent, note, viewed_at, signed_at from signers where document_id = $1 order by n', [id]);

export async function savePaper(q: Q, at: At, b: any, user: string | null) {
  const h = await homeOf(q, at), old = b.id ? await q.one('select * from documents where id = $1 for update', [b.id]) || fail(404, 'Not found') : null; if (old && old.status !== 'Draft') fail(409, 'This was sent already and can no longer be changed. Make a copy instead.');
  const template = old ? old.template : !!b.template, l = (Array.isArray(b.signers) ? b.signers : []).slice(0, 10), body = cleanBody(b.body, l.length), contact = isId(b.contact) ? (await q.one('select id from contacts where id = $1 and deleted_at is null', [b.contact]))?.id : null, v = [contact || null, text(b.name, 'a name', 160, 1, 'name'), JSON.stringify(body), cur(b.currency, currencyOf(h)), priceOf(body), body.some(x => x.t === 'Payment'), !!b.ordered, /^\d{4}-\d\d-\d\d$/.test(b.ends_on) ? b.ends_on : null];
  const id = old ? (await q.all('update documents set contact_id = $2, name = $3, body = $4, currency = $5, total = $6, pay = $7, ordered = $8, ends_on = $9, updated_at = now() where id = $1', [old.id, ...v]), old.id as string) : (await q.one('insert into documents (contact_id, name, body, currency, total, pay, ordered, ends_on, agency_id, account_id, template, user_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id', [...v, at.agency, at.account, template, user]))!.id as string;
  await q.all('delete from signers where document_id = $1', [id]); let n = 0;
  for (const s of l) { const mail = s.email ? email(s.email) : null, phone = maybe(s.phone, 'phone', 40), k = isId(s.contact_id) ? s.contact_id : mail ? await personFor(q, at, { email: mail, source: 'Document', make: false }) : null; await q.all('insert into signers (agency_id, account_id, document_id, contact_id, n, name, email, phone) values ($1, $2, $3, (select id from contacts where id = $4), $5, $6, $7, $8)', [at.agency, at.account, id, k, ++n, text(s.name, 'the name of the person who signs', 160, 1, 'signers'), mail, phone]) }
  return id;
}
/** Tells one person that there is something to sign. */
async function invite(q: Q, at: At, h: Home, d: any, s: any, by: By, user: string | null, o: { note?: string } = {}) {
  const w = (x: string) => t(h.lang, x), link = `${h.base}/d/${s.code}`, head = `${w('Please sign')}: ${d.name}`, body = [`${w('Hello')} ${s.name},`, '', w('Here is a document for you to read and sign.'), '', d.name, ...(d.ends_on ? [`${w('Valid until')}: ${day(d.ends_on, h.lang)}`] : []), '', link, '', h.name].join('\n');
  if (by !== 'Email') { if (!s.contact_id) return by === 'SMS' ? 'Text messages need a contact with a phone number' : 'This needs a contact. Choose the person from your contacts.'; const sms = `${h.name}: ${head}. ${link}`, x: Parameters<typeof tell>[4] = { key: `sign:${s.id}:${Date.now()}`, use: 'document', vars: { what: d.name, link, first_name: String(s.name).split(/\s+/)[0]! }, subject: `${head} (${h.name})`, text: by === 'SMS' ? sms : body, sms, user, auto: user ? null : 'Documents' }, why = await tell(q, at, s.contact_id, by, x); if (why) return why; if (x.note) o.note = x.note }
  else { if (!s.email) return 'Every person who signs needs an email address'; if (s.contact_id) { const why = await tell(q, at, s.contact_id, 'Email', { key: `sign:${s.id}:${Date.now()}`, subject: `${head} (${h.name})`, text: body, user, auto: user ? null : 'Documents' }); if (why) return why } else { const m = await signOf(q, user, h, true); await deliver(q, at, 'mail', `sign:${s.id}:${Date.now()}`, { to: s.email, from: h.name, reply: h.profile.email || undefined, subject: `${head} (${h.name})`, text: body + (m ? `\n\n${m.text}` : '') }) } }
  await q.all(`update signers set status = case when status = 'Waiting' then 'Sent' else status end where id = $1`, [s.id]); return null;
}
export async function sendPaper(q: Q, at: At, id: string, o: { by: By | 'Link'; user: string | null; who: string; note?: string }) {
  const d = await q.one('select *, ends_on::text as ends_on from documents where id = $1 for update', [id]) || fail(404, 'Not found'), h = await homeOf(q, at); if (d.template) fail(409, 'This is a template. Make a document from it first.'); if (!['Draft', 'Sent', 'Viewed'].includes(d.status)) fail(409, 'This document is finished'); let l = await signersOf(q, id);
  if (!l.length) fail(400, 'Add at least one person who signs', 'signers'); if (d.status === 'Draft') {
    for (const s of l) if (!(d.body as Block[]).some(b => b.who === s.n && b.t === 'Signature')) fail(400, 'Everybody who signs needs a place for the signature', 'body');
    const contact = d.contact_id || l.find(s => s.contact_id)?.contact_id || null, v = contact ? await values(q, at, contact, {}, h) : null; if (v) for (const b of d.body as Block[]) if (b.x) b.x = b.t === 'Text' ? draw.san(merge(b.x, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!)])))) : merge(b.x, v);
    // From here on the words are fixed. The fingerprint shows later that nobody changed them.
    await q.all(`update documents set body = $2, contact_id = $3, sha = $4, status = 'Sent', sent_at = now() where id = $1`, [id, JSON.stringify(d.body), contact, print(d, l)]); await note(q, id, 'Sent', o.who);
  }
  if (o.by !== 'Link') { const open = l.filter(s => ['Waiting', 'Sent', 'Viewed'].includes(s.status)); for (const s of d.ordered ? open.slice(0, 1) : open) { const why = await invite(q, at, h, d, s, o.by, o.user, o); if (why) fail(409, why) } } return (await signersOf(q, id)).map(s => ({ name: s.name, link: `${h.base}/d/${s.code}` }));
}
export const whole = async (q: Q, d: any) => { const l = await signersOf(q, d.id); return !!d.sha && print(d, l) === d.sha };
const PNG = /^data:image\/png;base64,[A-Za-z0-9+/=]{50,200000}$/;
/** A person signs, or says no. Returns where to go next. */
export async function sign(at: At, code: string, b: any, ip: string, agent: string) {
  return await tx(acc(at), async q => {
    const s0 = await q.one('select document_id from signers where code = $1', [code]) || fail(404, 'Not found'), d = (await q.one('select *, ends_on::text as ends_on, ends_on < current_date as over from documents where id = $1 for update', [s0.document_id]))!, l = await signersOf(q, d.id), s = l.find(x => x.code === code)!, h = await homeOf(q, at), w = (x: string) => t(h.lang, x);
    if (!['Sent', 'Viewed'].includes(d.status) || d.over) fail(409, 'This document can no longer be signed'); if (s.status === 'Signed' || s.status === 'Declined') fail(409, 'You have already answered'); if (d.ordered && l.some(x => x.n < s.n && x.status !== 'Signed')) fail(409, 'Somebody else signs first. You get a message when it is your turn.');
    const owner = d.user_id && await q.one('select u.email, u.lang from users u where id = $1', [d.user_id]), tellOwner = async (head: string) => { if (owner) await deliver(q, at, 'mail', `doc:${d.id}:${head}:${s.n}`, { to: owner.email, from: h.name, subject: `${t(owner.lang, head)}: ${d.name}`, text: `${s.name}\n${d.name}\n\n${h.base}/#document/${d.id}` }) };
    if (b?.no) { await q.all(`update signers set status = 'Declined', note = $2, ip = $3, agent = $4, signed_at = now() where id = $1`, [s.id, maybe(b.note, 'note', 1000), ip, agent.slice(0, 300)]); await q.all(`update documents set status = 'Declined', done_at = now() where id = $1`, [d.id]); await note(q, d.id, 'Declined', s.name, ip); await tellOwner('A document was declined'); return {} }
    if (!b?.agree) fail(400, 'Tick the box to say that you agree', 'agree'); const mine = (d.body as Block[]).filter(x => FILL.has(x.t) && x.who === s.n), A: Record<string, unknown> = {}, name = text(b.name, 'your name', 160, 2, 'name'), drawing = b.drawing ? PNG.test(String(b.drawing)) ? String(b.drawing) : fail(400, 'Draw your signature again', 'drawing') : null;
    for (const x of mine) { const v = b.answers?.[x.id]; if (x.t === 'Signature') A[x.id] = name; else if (x.t === 'Date') A[x.id] = new Date().toISOString().slice(0, 10); else if (x.t === 'Initials') A[x.id] = clean(b.initials, 10).trim() || name.split(/\s+/).map(y => y[0]).join('').toUpperCase().slice(0, 5); else if (x.t === 'Tick box') { if (x.need && v !== true) fail(400, 'Please answer this question.', x.id); A[x.id] = v === true } else { const y = clean(v, 2000).trim(); if (x.need && !y) fail(400, 'Please answer this question.', x.id); A[x.id] = y } }
    await q.all(`update signers set status = 'Signed', answers = $2, sign_name = $3, drawing = $4, ip = $5, agent = $6, signed_at = now() where id = $1`, [s.id, A, name, drawing, ip, agent.slice(0, 300)]); await note(q, d.id, 'Signed', `${s.name} (${name})`, ip);
    const left = l.filter(x => x.id !== s.id && x.status !== 'Signed'); if (left.length) { if (d.ordered) await invite(q, at, h, d, left[0], 'Email', null); await tellOwner('Somebody has signed'); return {} }
    let next: string | undefined; await q.all(`update documents set status = 'Signed', done_at = now() where id = $1`, [d.id]); await note(q, d.id, 'Finished', 'System');
    if (d.pay && d.total > 0) {
      const P = (d.body as Block[]).filter(x => x.t === 'Price table'), one = P.length === 1 ? P[0]!.doc! : { items: P.map((x, i) => ({ name: P.length > 1 ? `${d.name} ${i + 1}` : d.name, qty: 1, price: draw.msums(x.doc).total, taxed: false })), taxes: [], discount: null };
      const id = await saveInvoice(q, at, { contact: d.contact_id, title: d.name, doc: one, currency: d.currency, due_on: new Date().toISOString().slice(0, 10), document: d.id }); await sendInvoice(q, at, id, { by: 'Link' }); await q.all('update documents set invoice_id = $2 where id = $1', [d.id, id]); const i = (await q.one('select code from invoices where id = $1', [id]))!; if (s.contact_id === d.contact_id || l.length === 1) next = `/i/${i.code}`;
    }
    for (const x of l) if (x.email) await deliver(q, at, 'mail', `signed:${x.id}`, { pdf: { kind: 'document', id: d.id }, to: x.email, from: h.name, reply: h.profile.email || undefined, subject: `${w('Signed by everybody')}: ${d.name}`, text: [`${w('Hello')} ${x.name},`, '', w('Everybody has signed. Here you can read, print and save the document:'), `${h.base}/d/${x.code}`, '', h.name].join('\n') });
    await tellOwner('Everybody has signed'); return { next };
  });
}
/** Every hour: what nobody signed in time. */
export async function expired() { await tx({ scope: 'system' }, q => q.all(`update documents set status = 'Expired', done_at = now() where status in ('Sent', 'Viewed') and ends_on < current_date`)) }
