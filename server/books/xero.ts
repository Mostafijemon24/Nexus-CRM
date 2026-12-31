// Xero. Addresses and fields as in Xero's own description: github.com/XeroAPI/Xero-OpenAPI (xero_accounting.yaml, xero-identity.yaml, xero-webhooks.yaml).
import { answer, big, cut, Refused, small, type Desk, type Driver, type Lists, type Made, type News, type Paper } from './kind.ts';

const API = 'https://api.xero.com/api.xro/2.0/';
const said = (j: any, s: number) => { const l = (j?.Elements || []).flatMap((e: any) => e.ValidationErrors || []).map((e: any) => e.Message).filter(Boolean); return l.length ? [...new Set(l)].join(' ') : String(j?.Detail || j?.Message || `Xero refused this (${s})`) };
async function ask(d: Desk, path: string, o: { get?: Record<string, string>; put?: object; post?: object; key?: string; since?: Date } = {}) {
  const b = o.put || o.post, r = await d.u.call(API + path + (o.get ? '?' + new URLSearchParams(o.get) : ''), { method: o.put ? 'PUT' : b ? 'POST' : 'GET', ...(b ? { json: b } : {}), headers: { accept: 'application/json', 'xero-tenant-id': d.b.org, ...(o.key ? { 'idempotency-key': o.key } : {}), ...(o.since ? { 'if-modified-since': o.since.toISOString() } : {}) } });
  if (r.status === 403) throw new Refused('Xero does not let us into this organisation any more. Connect it again.', { again: true, wait: 3600, login: true }); const j = answer(r, said(r.json, r.status)); if (!j) throw new Refused('Xero did not answer in full', { again: true }); return j;
}
const when = (v: any) => { const m = /\/Date\((-?\d+)/.exec(String(v || '')); return m ? new Date(Number(m[1])) : v ? new Date(v) : null }, iso = (v: any) => when(v)?.toISOString() || '', lit = (s: string) => `"${s.replace(/["\\]/g, '')}"`;
async function pages(d: Desk, name: string, get: Record<string, string> = {}, since?: Date) { const all: any[] = []; for (let p = 1; p <= 30; p++) { const l = (await ask(d, name, { get: { ...get, page: String(p), pageSize: '100' }, since }))[name] || []; all.push(...l); if (l.length < 100) break } return all }
const phone = (x: any) => { const p = (x.Phones || []).find((p: any) => p.PhoneType === 'DEFAULT' && p.PhoneNumber) || (x.Phones || []).find((p: any) => p.PhoneNumber); return p ? [p.PhoneCountryCode && '+' + String(p.PhoneCountryCode).replace(/\D/g, ''), p.PhoneAreaCode, p.PhoneNumber].filter(Boolean).join(' ') : null };
const paper = (d: Desk, p: Paper) => ({ Contact: { ContactID: p.customer }, Date: p.date, LineAmountTypes: 'Exclusive', CurrencyCode: p.currency, Reference: p.mark, Status: 'AUTHORISED', LineItems: p.lines.map(l => ({ Description: cut([l.name, l.about].filter(Boolean).join(', '), 4000), Quantity: l.qty, UnitAmount: big(l.unit, p.currency), AccountCode: d.b.map.income, ...(l.item ? { ItemCode: l.item } : {}), ...(l.taxed && p.tax && p.taxId ? { TaxType: p.taxId, TaxAmount: big(l.tax, p.currency) } : { TaxType: p.noTax || 'NONE' }) })) });
const news: Record<string, (x: any) => News | null> = {
  Contacts: x => ({ kind: 'customer', id: x.ContactID, at: iso(x.UpdatedDateUTC), gone: x.ContactStatus === 'ARCHIVED' || x.ContactStatus === 'GDPRREQUEST', name: x.Name, first: x.FirstName, last: x.LastName, email: x.EmailAddress || null, phone: phone(x) }),
  Items: x => ({ kind: 'product', id: x.ItemID, at: iso(x.UpdatedDateUTC), name: x.Name || x.Code, sku: x.Code || null }),
  Invoices: x => x.Type !== 'ACCREC' ? null : { kind: 'invoice', id: x.InvoiceID, at: iso(x.UpdatedDateUTC), gone: ['VOIDED', 'DELETED'].includes(x.Status), number: x.InvoiceNumber, total: small(x.Total, x.CurrencyCode || 'USD'), currency: x.CurrencyCode },
  Payments: x => { if (x.PaymentType && x.PaymentType !== 'ACCRECPAYMENT') return null; const c = x.Invoice?.CurrencyCode || 'USD'; return { kind: 'payment', id: x.PaymentID, at: iso(x.UpdatedDateUTC), gone: x.Status === 'DELETED', mark: /CRM-[0-9a-f]{12}/.exec(x.Reference || '')?.[0] || null, date: iso(x.Date).slice(0, 10), currency: x.Invoice?.CurrencyCode, method: x.Reference || null, parts: x.Invoice?.InvoiceID ? [{ invoice: x.Invoice.InvoiceID, amount: small(x.Amount, c) }] : [] } },
};
const SET: Record<string, string> = { customer: 'Contacts', product: 'Items', invoice: 'Invoices', payment: 'Payments' };
const paid = async (d: Desk, what: object, m: { account: string; date: string; amount: number; currency: string; mark: string }, key: string): Promise<Made> => ({ id: (await ask(d, 'Payments', { key, put: { Payments: [{ ...what, Account: { AccountID: m.account }, Date: m.date, Amount: big(m.amount, m.currency), Reference: m.mark }] } })).Payments[0].PaymentID });
export const xero: Driver = {
  needsItem: false,
  async lists(d) {
    const o = (await ask(d, 'Organisation')).Organisations?.[0] || {}, a: any[] = (await ask(d, 'Accounts')).Accounts || [], t: any[] = (await ask(d, 'TaxRates')).TaxRates || [], on = (x: any) => !x.Status || x.Status === 'ACTIVE';
    return { name: o.Name || '', country: String(o.CountryCode || ''), currency: String(o.BaseCurrency || ''), accounts: a.filter(on).flatMap((x): Lists['accounts'] => x.Class === 'REVENUE' && x.Code ? [{ id: String(x.Code), name: `${x.Code} ${x.Name}`, k: 'income' as const }] : x.Type === 'BANK' || x.EnablePaymentsToAccount ? [{ id: String(x.AccountID), name: [x.Code, x.Name].filter(Boolean).join(' '), k: 'bank' as const }] : []), taxes: t.filter(x => on(x) && x.CanApplyToRevenue !== false).map(x => ({ id: String(x.TaxType), name: String(x.Name), rate: Number(x.EffectiveRate) })), items: [],
      spend: a.filter(on).flatMap((x): NonNullable<Lists['spend']> => x.Class === 'EXPENSE' && x.Code ? [{ id: String(x.Code), name: `${x.Code} ${x.Name}`, k: 'expense' as const }] : x.Type === 'BANK' || x.EnablePaymentsToAccount ? [{ id: String(x.AccountID), name: [x.Code, x.Name].filter(Boolean).join(' '), k: 'from' as const }] : []), buys: t.filter(x => on(x) && x.CanApplyToExpenses !== false).map(x => ({ id: String(x.TaxType), name: String(x.Name) })) };
  },
  async people(d, p) {
    const l = [...p.email && !/["\\]/.test(p.email) ? (await ask(d, 'Contacts', { get: { where: `EmailAddress==${lit(p.email)}` } })).Contacts || [] : [], ...p.name && !/["\\]/.test(p.name) ? (await ask(d, 'Contacts', { get: { where: `Name==${lit(p.name)}` } })).Contacts || [] : []].filter(x => x.ContactStatus !== 'ARCHIVED');
    return [...new Map(l.map(x => [x.ContactID, { id: x.ContactID as string, name: String(x.Name), email: x.EmailAddress || null }])).values()];
  },
  async putPerson(d, p, key, old) { const b = { Contacts: [{ ...(old ? { ContactID: old.id } : {}), Name: cut(p.name, 255), FirstName: cut(p.first, 255), LastName: cut(p.last, 255), ...(p.email ? { EmailAddress: p.email } : {}), ...(p.phone ? { Phones: [{ PhoneType: 'DEFAULT', PhoneNumber: cut(p.phone, 50) }] } : {}) }] }; return { id: (await ask(d, old ? 'Contacts/' + old.id : 'Contacts', { key, ...(old ? { post: b } : { put: b }) })).Contacts[0].ContactID } },
  async goods(d, g) { if (!g.sku || /["\\]/.test(g.sku)) return []; return ((await ask(d, 'Items', { get: { where: `Code==${lit(g.sku.slice(0, 30))}` } })).Items || []).map((x: any) => ({ id: x.ItemID, extra: { code: x.Code } })) },
  async putGood(d, g, key, old) { const b = { Items: [{ Code: cut(old?.extra?.code || g.sku, 30), Name: cut(g.name, 50), ...(g.about ? { Description: cut(g.about, 4000) } : {}), SalesDetails: { ...(g.currency === (d.b.currency || g.currency) ? { UnitPrice: big(g.price, g.currency) } : {}), AccountCode: g.account } }] }, x = (await ask(d, old ? 'Items/' + old.id : 'Items', { key, ...(old ? { post: b } : { put: b }) })).Items[0]; return { id: x.ItemID, extra: { code: x.Code } } },
  async putInvoice(d, p, key, old) { const b = { Invoices: [{ Type: 'ACCREC', ...(old ? { InvoiceID: old.id } : {}), InvoiceNumber: cut(p.number, 255), DueDate: p.due || p.date, ...paper(d, p) }] }, x = (await ask(d, old ? 'Invoices/' + old.id : 'Invoices', { key, ...(old ? { post: b } : { put: b }) })).Invoices[0]; return { id: x.InvoiceID, total: small(x.Total, p.currency) } },
  async cancel(d, id, key) { await ask(d, 'Invoices/' + id, { key, post: { Invoices: [{ InvoiceID: id, Status: 'VOIDED' }] } }) },
  putMoney: (d, m, key) => paid(d, { Invoice: { InvoiceID: m.invoice } }, m, key),
  /* A credit note first, then the money that goes back for it. */
  async putRefund(d, p, account, key, step, old) {
    let c: Made | undefined = old; if (!c) { const x = (await ask(d, 'CreditNotes', { key, put: { CreditNotes: [{ Type: 'ACCRECCREDIT', CreditNoteNumber: cut(p.number, 255), ...paper(d, p) }] } })).CreditNotes[0]; c = { id: x.CreditNoteID, total: small(x.Total, p.currency) }; await step(c) }
    if (!(old?.extra as any)?.back) { const all = (await ask(d, 'CreditNotes/' + c.id)).CreditNotes?.[0]; if (!all || Number(all.RemainingCredit ?? 1) > 0) await paid(d, { CreditNote: { CreditNoteID: c.id } }, { account, date: p.date, amount: p.total, currency: p.currency, mark: p.mark }, key + '-b') } return { ...c, extra: { back: true } };
  },
  /* A bill of the supplier and the payment for it, because our login may write bills and payments. A paid bill cannot be changed: it is taken back and written again. */
  async putExpense(d, e, key, step, old) {
    let bill = old && !old.extra?.gone ? old.id : null; const say = JSON.stringify(e); if (bill && (old!.extra?.pay || old!.extra?.say !== say || old!.extra?.total !== e.amount)) { await this.dropExpense(d, old!, key + 'x', step); bill = null } const net = e.amount - e.tax;
    if (!bill) {
      const seen = ((await ask(d, 'Invoices', { get: { where: `InvoiceNumber==${lit(e.mark)}`, page: '1' } })).Invoices || []).find((x: any) => x.InvoiceNumber === e.mark && x.Type === 'ACCPAY' && !['VOIDED', 'DELETED'].includes(x.Status)), who = seen ? null : (await this.people(d, { name: e.supplier })).find(x => x.name.toLowerCase() === e.supplier.toLowerCase())?.id || (await this.putPerson(d, { name: e.supplier, first: '', last: '' }, key + 'c')).id;
      const x = seen || (await ask(d, 'Invoices', { key, put: { Invoices: [{ Type: 'ACCPAY', InvoiceNumber: e.mark, Contact: { ContactID: who }, Date: e.day, DueDate: e.day, LineAmountTypes: 'Exclusive', CurrencyCode: e.currency, Status: 'AUTHORISED', LineItems: [{ Description: cut(e.what, 4000), Quantity: 1, UnitAmount: big(net, e.currency), AccountCode: e.account, ...(e.taxId ? { TaxType: e.taxId, TaxAmount: big(e.tax, e.currency) } : { TaxType: 'NONE' }) }] }] } })).Invoices[0];
      bill = x.InvoiceID as string; const total = small(x.Total, e.currency); await step({ id: bill, total, extra: { pay: null, gone: false, file: null, say, total } }); if (total !== e.amount) return { id: bill, total }; if (seen && Number(x.AmountDue) === 0) return { id: bill, total, extra: { pay: x.Payments?.[0]?.PaymentID || null } };
    }
    return { id: bill, total: e.amount, extra: { pay: (await paid(d, { Invoice: { InvoiceID: bill } }, { account: e.from, date: e.day, amount: e.amount, currency: e.currency, mark: e.mark }, key + 'p')).id } };
  },
  async dropExpense(d, old, key, step) {
    if (old.extra?.pay) await ask(d, 'Payments/' + old.extra.pay, { key: key + 'd', post: { Status: 'DELETED' } }); await step({ id: old.id, extra: { pay: null } }); await this.cancel(d, old.id, key + 'v'); await step({ id: old.id, extra: { gone: true } });
  },
  async putReceipt(d, id, f, key) { const r = await d.u.call(`${API}Invoices/${id}/Attachments/${encodeURIComponent(f.name.replace(/[^\w. -]/g, '_'))}`, { method: 'PUT', body: f.data, headers: { accept: 'application/json', 'content-type': f.type, 'xero-tenant-id': d.b.org, 'idempotency-key': key }, ms: 60_000 }); answer(r, said(r.json, r.status)) },
  async find(d, kind, mark) {
    if (kind === 'payment') { const x = ((await ask(d, 'Payments', { get: { where: `Reference==${lit(mark)}` } })).Payments || []).find((x: any) => x.Status !== 'DELETED' && x.Reference === mark && x.PaymentType === 'ACCRECPAYMENT'); return x ? { id: x.PaymentID } : null }
    const n = kind === 'invoice' ? 'Invoices' : 'CreditNotes', x = ((await ask(d, n, { get: { where: `Reference==${lit(mark)}`, page: '1' } }))[n] || []).find((x: any) => x.Reference === mark && !['VOIDED', 'DELETED'].includes(x.Status)); return x ? { id: x.InvoiceID || x.CreditNoteID, total: small(x.Total, x.CurrencyCode || 'USD') } : null;
  },
  async one(d, kind, id) { const n = SET[kind]; if (!n) return null; try { const x = (await ask(d, `${n}/${encodeURIComponent(id)}`))[n]?.[0]; return x ? news[n]!(x) : null } catch (e: any) { if (e.again) throw e; return null } },
  async changes(d, since) { const out: News[] = []; for (const n of ['Contacts', 'Invoices', 'Payments']) for (const x of await pages(d, n, {}, since)) { const y = news[n]!(x); if (y) out.push(y) } return out },
};
