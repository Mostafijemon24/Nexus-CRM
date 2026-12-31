// QuickBooks Online. Fields as in Intuit's own code: QuickBooks-V3-PHP-SDK (src/XSD/Finance.xsd), QuickBooks-V3-Java-SDK and QuickBooks-V3-DotNET-SDK.
import { randomUUID } from 'node:crypto';
import { answer, big, cut, Refused, small, type Desk, type Driver, type Lists, type Made, type News, type Paper, type Receipt } from './kind.ts';

const HOST = (box: boolean) => box ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com';
export const qbUrl = (org: string, box: boolean, path: string, o: Record<string, string> = {}) => `${HOST(box)}/v3/company/${encodeURIComponent(org)}/${path}?${new URLSearchParams({ ...o, minorversion: '75' })}`;
const fault = (j: any, s: number) => { const e = j?.Fault?.Error?.[0]; return e ? [e.Message, e.Detail].filter(Boolean).filter((x, i, l) => l.indexOf(x) === i).join(': ') : `QuickBooks refused this (${s})` };
async function ask(d: Desk, path: string, o: { get?: Record<string, string>; body?: object; key?: string } = {}) {
  const r = await d.u.call(qbUrl(d.b.org, d.b.sandbox, path, { ...o.get, ...(o.key ? { requestid: o.key } : {}) }), { ...(o.body ? { json: o.body } : {}), headers: { accept: 'application/json' } }), j = answer(r, fault(r.json, r.status));
  if (j?.Fault) throw new Refused(fault(j, r.status)); if (!j) throw new Refused('QuickBooks did not answer in full', { again: true }); return j;
}
const lit = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const list = async (d: Desk, entity: string, where = '', max = 1000, start = 1): Promise<any[]> => (await ask(d, 'query', { get: { query: `select * from ${entity}${where ? ' ' + where : ''} startposition ${start} maxresults ${max}` } })).QueryResponse?.[entity] || [];
const ref = (value: string) => ({ value }), day = (s: any) => String(s || '').slice(0, 10), curOf = (x: any, d: Desk) => String(x.CurrencyRef?.value || d.b.currency || 'USD');
const us = (d: Desk) => d.b.country === 'US';
const lines = (d: Desk, p: Paper) => p.lines.map(l => { const item = l.item || d.b.map.item; if (!item) throw new Refused('Choose a product in QuickBooks for lines without one of their own'); const code = us(d) ? l.taxed && p.tax ? 'TAX' : 'NON' : l.taxed && p.tax ? p.taxId : p.noTax; return { Amount: big(l.net, p.currency), Description: cut([l.name, l.about].filter(Boolean).join('\n'), 4000), DetailType: 'SalesItemLineDetail', SalesItemLineDetail: { ItemRef: ref(item), Qty: l.qty, UnitPrice: big(l.unit, p.currency), ...(code ? { TaxCodeRef: ref(code) } : {}) } } });
/** In the United States the tax is one amount for the whole paper. Elsewhere every line has a code and QuickBooks adds it up. */
const paper = (d: Desk, p: Paper) => ({ CustomerRef: ref(p.customer), DocNumber: p.number.slice(0, 21), TxnDate: p.date, ...(p.due ? { DueDate: p.due } : {}), CurrencyRef: ref(p.currency), PrivateNote: cut([p.mark, p.note].filter(Boolean).join(' '), 1000), Line: lines(d, p), ...(p.email ? { BillEmail: { Address: p.email } } : {}), ...(us(d) ? p.tax ? { TxnTaxDetail: { ...(p.taxId ? { TxnTaxCodeRef: ref(p.taxId) } : {}), TotalTax: big(p.tax, p.currency) } } : {} : { GlobalTaxCalculation: p.tax || p.noTax ? 'TaxExcluded' : 'NotApplicable' }) });
const made = (x: any, c?: string): Made => ({ id: String(x.Id), ...(c ? { total: small(x.TotalAmt, c) } : {}) });
const token = async (d: Desk, path: string, name: string, id: string) => { const x = (await ask(d, `${path}/${encodeURIComponent(id)}`))[name]; if (!x) throw new Refused('This is not in QuickBooks any more'); return x };
const news: Record<string, (x: any, d: Desk) => News> = {
  Customer: x => ({ kind: 'customer', id: String(x.Id), at: x.MetaData?.LastUpdatedTime || '', gone: x.status === 'Deleted' || x.Active === false, name: x.DisplayName, first: x.GivenName, last: x.FamilyName, company: x.CompanyName || null, email: x.PrimaryEmailAddr?.Address || null, phone: x.PrimaryPhone?.FreeFormNumber || null }),
  Item: (x, d) => ({ kind: 'product', id: String(x.Id), at: x.MetaData?.LastUpdatedTime || '', gone: x.status === 'Deleted' || x.Active === false, name: x.Name, sku: x.Sku || null, ...(x.UnitPrice != null ? { price: small(x.UnitPrice, d.b.currency || 'USD') } : {}), currency: d.b.currency || 'USD' }),
  Invoice: (x, d) => ({ kind: 'invoice', id: String(x.Id), at: x.MetaData?.LastUpdatedTime || '', gone: x.status === 'Deleted' || (Number(x.TotalAmt) === 0 && /void/i.test(x.PrivateNote || '')), number: x.DocNumber, total: small(x.TotalAmt, curOf(x, d)), currency: curOf(x, d) }),
  Payment: (x, d) => { const c = curOf(x, d); return { kind: 'payment', id: String(x.Id), at: x.MetaData?.LastUpdatedTime || '', gone: x.status === 'Deleted', mark: /CRM-[0-9a-f]{12}/.exec(x.PrivateNote || '')?.[0] || null, date: day(x.TxnDate), currency: c, method: x.PaymentRefNum || null, parts: (x.Line || []).flatMap((l: any) => (l.LinkedTxn || []).filter((t: any) => t.TxnType === 'Invoice').map((t: any) => ({ invoice: String(t.TxnId), amount: small(l.Amount, c) }))) } },
};
const NAME: Record<string, [string, string]> = { customer: ['customer', 'Customer'], product: ['item', 'Item'], invoice: ['invoice', 'Invoice'], payment: ['payment', 'Payment'] };
export const quickbooks: Driver = {
  needsItem: true,
  async lists(d) {
    const [c, p, a, t, i] = [(await list(d, 'CompanyInfo'))[0] || {}, (await list(d, 'Preferences'))[0] || {}, await list(d, 'Account'), await list(d, 'TaxCode'), await list(d, 'Item')], on = (x: any) => x.Active !== false;
    return { name: c.CompanyName || '', country: String(c.Country || 'US'), currency: String(p.CurrencyPrefs?.HomeCurrency?.value || 'USD'), own: String(c.Country || 'US') === 'US',
      accounts: a.filter(on).flatMap((x): Lists['accounts'] => { const k = /Income$/.test(x.AccountType) ? 'income' as const : ['Bank', 'Other Current Asset'].includes(x.AccountType) ? 'bank' as const : null; return k ? [{ id: String(x.Id), name: String(x.FullyQualifiedName || x.Name), k }] : [] }),
      spend: a.filter(on).flatMap((x): NonNullable<Lists['spend']> => { const k = ['Expense', 'Other Expense', 'Cost of Goods Sold'].includes(x.AccountType) ? 'expense' as const : ['Bank', 'Credit Card'].includes(x.AccountType) ? 'from' as const : null; return k ? [{ id: String(x.Id), name: String(x.FullyQualifiedName || x.Name), k }] : [] }), buys: String(c.Country || 'US') === 'US' ? [] : t.filter(on).map(x => ({ id: String(x.Id), name: String(x.Name) })),
      taxes: t.filter(on).map(x => ({ id: String(x.Id), name: String(x.Name) })), items: i.filter(x => on(x) && ['Service', 'NonInventory', 'Inventory'].includes(x.Type)).map(x => ({ id: String(x.Id), name: String(x.FullyQualifiedName || x.Name) })) };
  },
  async people(d, p) {
    const l = [...p.email ? await list(d, 'Customer', `where PrimaryEmailAddr = ${lit(p.email)}`, 20).catch(e => { if (e.again) throw e; return [] }) : [], ...p.name ? await list(d, 'Customer', `where DisplayName = ${lit(p.name)}`, 20) : []];
    return [...new Map(l.map(x => [String(x.Id), { id: String(x.Id), name: String(x.DisplayName), email: x.PrimaryEmailAddr?.Address || null }])).values()];
  },
  async putPerson(d, p, key, old) {
    const x = old ? await token(d, 'customer', 'Customer', old.id) : null, name = cut(p.name, 500).replace(/[:\t\n]/g, ' ');
    return made((await ask(d, 'customer', { key, body: { ...(x ? { Id: x.Id, SyncToken: x.SyncToken, sparse: true } : {}), DisplayName: name, GivenName: cut(p.first, 100), FamilyName: cut(p.last, 100), ...(p.company ? { CompanyName: cut(p.company, 500) } : {}), ...(p.email ? { PrimaryEmailAddr: { Address: p.email } } : {}), ...(p.phone ? { PrimaryPhone: { FreeFormNumber: cut(p.phone, 30) } } : {}) } })).Customer);
  },
  async goods(d, g) { const l = [...g.sku ? await list(d, 'Item', `where Sku = ${lit(g.sku)}`, 5).catch(e => { if (e.again) throw e; return [] }) : [], ...await list(d, 'Item', `where Name = ${lit(cut(g.name, 100).replace(/:/g, ' '))}`, 5)]; return l.filter(x => x.Type !== 'Category').map(x => ({ id: String(x.Id) })) },
  async putGood(d, g, key, old) {
    const x = old ? await token(d, 'item', 'Item', old.id) : null;
    return made((await ask(d, 'item', { key, body: { ...(x ? { Id: x.Id, SyncToken: x.SyncToken, sparse: true } : { Type: 'Service', IncomeAccountRef: ref(g.account) }), Name: cut(g.name, 100).replace(/:/g, ' '), ...(g.sku ? { Sku: cut(g.sku, 100) } : {}), ...(g.about ? { Description: cut(g.about, 4000) } : {}), ...(g.currency === (d.b.currency || g.currency) ? { UnitPrice: big(g.price, g.currency) } : {}), ...(us(d) ? { Taxable: g.taxed } : {}) } })).Item);
  },
  async putInvoice(d, p, key, old) { const x = old ? await token(d, 'invoice', 'Invoice', old.id) : null; return made((await ask(d, 'invoice', { key, body: { ...paper(d, p), ...(x ? { Id: x.Id, SyncToken: x.SyncToken, sparse: true } : {}) } })).Invoice, p.currency) },
  async cancel(d, id, key) { const x = await token(d, 'invoice', 'Invoice', id); await ask(d, 'invoice', { key, get: { operation: 'void' }, body: { Id: x.Id, SyncToken: x.SyncToken } }) },
  async putMoney(d, m, key) { const a = big(m.amount, m.currency); return made((await ask(d, 'payment', { key, body: { CustomerRef: ref(m.customer), TotalAmt: a, TxnDate: m.date, CurrencyRef: ref(m.currency), DepositToAccountRef: ref(m.account), ...(m.ref ? { PaymentRefNum: cut(m.ref, 21) } : {}), PrivateNote: m.mark, Line: [{ Amount: a, LinkedTxn: [{ TxnId: m.invoice, TxnType: 'Invoice' }] }] } })).Payment) },
  async putRefund(d, p, account, key) { const { DueDate: _, ...x } = paper(d, p) as any; return made((await ask(d, 'refundreceipt', { key, body: { ...x, DepositToAccountRef: ref(account) } })).RefundReceipt, p.currency) },
  /* A purchase: an expense that is paid already. In the United States QuickBooks keeps no tax on purchases, so the whole amount is the cost. */
  async putExpense(d, e, key, _step, old) {
    const name = cut(e.supplier, 100).replace(/[:\t\n]/g, ' '), other = cut(name, 85) + ' (supplier)', near = async (n: string) => (await list(d, 'Vendor', `where DisplayName = ${lit(n)}`, 5))[0], add = async (n: string, part: string) => (await ask(d, 'vendor', { key: key + part, body: { DisplayName: n } })).Vendor;
    const v = await near(name) || await near(other) || await add(name, 'v').catch(x => { if (x.again) throw x; return add(other, 'w') }), from = (await list(d, 'Account', `where Id = ${lit(e.from)}`, 1))[0]; if (!from) throw new Refused('Choose again in the settings what expenses are paid from');
    const x = old ? await token(d, 'purchase', 'Purchase', old.id) : (await list(d, 'Purchase', `where DocNumber = ${lit(e.mark)}`, 5)).find(x => x.PrivateNote?.includes(e.mark)), home = us(d), net = home ? e.amount : e.amount - e.tax;
    const y = (await ask(d, 'purchase', { key, body: { ...(x ? { Id: x.Id, SyncToken: x.SyncToken, sparse: true } : {}), PaymentType: from.AccountType === 'Credit Card' ? 'CreditCard' : 'Cash', AccountRef: ref(e.from), EntityRef: { value: String(v.Id), type: 'Vendor' }, TxnDate: e.day, DocNumber: e.mark, PrivateNote: e.mark, CurrencyRef: ref(e.currency), ...(home ? {} : { GlobalTaxCalculation: e.taxId ? 'TaxExcluded' : 'NotApplicable' }), Line: [{ Amount: big(net, e.currency), Description: cut(e.what, 4000), DetailType: 'AccountBasedExpenseLineDetail', AccountBasedExpenseLineDetail: { AccountRef: ref(e.account), ...(!home && e.taxId ? { TaxCodeRef: ref(e.taxId) } : {}) } }] } })).Purchase; return made(y, e.currency);
  },
  async dropExpense(d, old, key) { const x = await token(d, 'purchase', 'Purchase', old.id).catch(e => { if (e.again) throw e; return null }); if (x) await ask(d, 'purchase', { key, get: { operation: 'delete' }, body: { Id: x.Id, SyncToken: x.SyncToken } }) },
  /* As in Upload() of DataService.cs of Intuit: a part with what it belongs to, and a part with the file. */
  async putReceipt(d, id, f: Receipt, key) {
    const line = 'crm' + randomUUID().replace(/-/g, ''), about = JSON.stringify({ AttachableRef: [{ EntityRef: { type: 'Purchase', value: id } }], FileName: f.name, ContentType: f.type }), H = (n: string, type: string, more = '') => `--${line}\r\nContent-Disposition: form-data; name="${n}"${more}\r\nContent-Type: ${type}\r\n`;
    const body = Buffer.concat([Buffer.from(`${H('file_metadata_0', 'application/json')}\r\n${about}\r\n${H('file_content_0', f.type, `; filename="${f.name.replace(/[^\w. -]/g, '_')}"`)}Content-Transfer-Encoding: binary\r\n\r\n`), f.data, Buffer.from(`\r\n--${line}--\r\n`)]);
    const r = await d.u.call(qbUrl(d.b.org, d.b.sandbox, 'upload', { requestid: key }), { body, headers: { accept: 'application/json', 'content-type': 'multipart/form-data; boundary=' + line }, ms: 60_000 }), j = answer(r, fault(r.json, r.status)), e = j?.AttachableResponse?.[0]?.Fault; if (e || j?.Fault) throw new Refused(fault(e ? { Fault: e } : j, r.status));
  },
  async find(d, kind, mark, o) {
    const [e, w] = kind === 'invoice' ? ['Invoice', `where DocNumber = ${lit(String(o.number).slice(0, 21))}`] : [kind === 'payment' ? 'Payment' : 'RefundReceipt', `where CustomerRef = ${lit(o.customer)} orderby MetaData.LastUpdatedTime desc`], x = (await list(d, e!, w, 50)).find(x => String(x.PrivateNote || '').includes(mark)); return x ? made(x, kind === 'payment' ? undefined : curOf(x, d)) : null;
  },
  async one(d, kind, id) { const [path, name] = NAME[kind] || []; if (!path) return null; try { const x = (await ask(d, `${path}/${encodeURIComponent(id)}`))[name!]; return x ? news[name!]!(x, d) : null } catch (e: any) { if (e.again) throw e; return null } },
  async changes(d, since) {
    const names = ['Customer', 'Invoice', 'Payment', ...d.b.goods ? ['Item'] : []], r = await ask(d, 'cdc', { get: { entities: names.join(','), changedSince: since.toISOString() } }), out: News[] = [];
    for (const n of names) {
      let l: any[] = (r.CDCResponse || []).flatMap((x: any) => x.QueryResponse || []).flatMap((x: any) => x[n] || []);
      if (l.length >= 1000) { const w = `where MetaData.LastUpdatedTime >= ${lit(since.toISOString())} orderby MetaData.LastUpdatedTime`; for (let s = 1; s < 20_000; s += 1000) { const m = await list(d, n, w, 1000, s); l.push(...m); if (m.length < 1000) break } l = [...new Map(l.map(x => [String(x.Id), x])).values()] } // more than fits in one answer
      out.push(...l.map(x => news[n]!(x, d)));
    } return out;
  },
};
