// The pages that can go with an email as a PDF file.
import type { FastifyInstance } from 'fastify';
import { tx, type Q } from '../db.ts';
import type { At } from '../fill.ts';
import { certPage } from '../members/certs.ts';
import { account, fail, id, limit } from '../http.ts';
import { invoice } from '../pay/money.ts';
import { invoicePage, lookOf, orderPage, paperPage } from '../pay/pages.ts';
import { signersOf } from '../pay/papers.ts';
import type { Module } from '../registry.ts';
import { auditPage } from '../report/audit.ts';
import { pageOf } from '../report/own.ts';
import { ticketPage } from '../shop/event.ts';
import { PdfError, pdfOn, pdfReply } from './pdf.ts';

export const invoicePaper = async (q: Q, at: At, id: string) => invoicePage(await lookOf(q, at), await invoice(q, id), [], await q.all(`select amount, method, at, refunded from payments where invoice_id = $1 and status <> 'Failed' order by at`, [id]));
/** The whole document as everybody sees it: the names of those who have signed, and the record at the end. */
export async function documentPaper(q: Q, at: At, id: string) { const d = await q.one('select *, ends_on::text as ends_on from documents where id = $1', [id]), l = d ? await signersOf(q, id) : []; return d ? paperPage(await lookOf(q, at), d, l, { ...l[0], n: 0, code: '', status: 'Done' }, null) : null }
export const orderPaper = async (q: Q, at: At, id: string) => { const o = await q.one('select o.*, c.name as contact, c.company, c.email from orders o left join contacts c on c.id = o.contact_id where o.id = $1', [id]); return o ? orderPage(await lookOf(q, at), { ...o, links: [] }, null, null, '') : null };
export const pdfs: Module['pdfs'] = {
  invoice: invoicePaper, document: documentPaper, order: orderPaper,
  certificate: async (q, at, id) => await q.one('select 1 from certificates where id = $1 and revoked_at is null', [id]) ? await certPage(q, at, id) : null,
  tickets: async (q, at, id) => { const o = await q.one('select code, (select event_id from sh_tickets where order_id = orders.id limit 1) as event from orders where id = $1', [id]), e = o?.event && await q.one('select * from sh_events where id = $1', [o.event]); return e ? await ticketPage(q, at, e, o!.code) : null },
  report: async (q, at, id) => { const x = await q.one('select * from rp_reports where id = $1', [id]); return x ? await pageOf(q, at, x) : null },
  audit: async (q, at, id) => { const x = await q.one('select * from rp_audits where id = $1', [id]); return x ? await auditPage(q, at, x) : null },
};
/** The team gets the same files. It does not count as seen by the customer. */
export async function paperRoutes(app: FastifyInstance) {
  app.get('/api/accounts/:acc/money/pdf/:kind/:id', async (r, p) => {
    const c = await account(r), z = r.params as any, T = ({ invoice: 'invoices', document: 'documents', order: 'orders' } as Record<string, string>)[z.kind]; if (!T) return fail(404, 'Not found'); if (!pdfOn()) return fail(409, 'PDF files are not set up on this server'); await limit('pdf:' + c.me.id, 60, 10);
    const at = { agency: c.agency.id, account: c.account.id }, s = await tx(c.scope, async q => await q.one(`select 1 from ${T} x where x.id = $1 and ($2::uuid is null or exists (select 1 from contacts k where k.id = x.contact_id and k.owner_id = $2))`, [id(z.id), c.onlyMine ? c.me.id : null]) ? await pdfs![z.kind]!(q, at, z.id) : null); if (!s) return fail(404, 'Not found');
    try { return await pdfReply(p, s) } catch (e) { if (e instanceof PdfError) return fail(503, e.message); throw e }
  });
}
