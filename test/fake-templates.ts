// The part of the pretend Meta that knows templates and forms. After the official documentation.
import { META } from './fakes.ts';

/** no: the next answers are this error. kind: Meta puts new templates into this category. errors: what Meta finds wrong in a form. */
export function metaTemplates(F: { answer: (r: RegExp, f: (a: any) => any) => void }) {
  const s = { templates: [] as any[], flows: [] as any[], log: [] as any[], uploads: [] as any[], no: null as any, kind: null as string | null, errors: [] as any[], n: 9100 }, G = 'graph\\.facebook\\.com/v27\\.0/', W = G + META.waba;
  const on = (r: string, f: (a: any) => any) => F.answer(new RegExp(r), a => { if (!/^(Bearer|OAuth) /.test(a.headers.authorization || '') || a.headers.authorization.split(' ')[1] !== META.token) return { status: 401, json: { error: { code: 190, message: 'Bad token' } } }; if (s.no) return { status: 400, json: { error: { message: 'Meta says no', type: 'OAuthException', ...s.no } } }; s.log.push(a); return { status: 200, json: f(a) } });
  const idOf = (a: any) => a.at.split('/')[2];
  on(`^(POST|DELETE) ${G}(91|777|888)\\d*$`, a => { const i = idOf(a), t = s.templates.find(x => x.id === i), f = s.flows.find(x => x.id === i); if (t) { Object.assign(t, { status: 'PENDING', components: a.body.components, ...(a.body.category ? { category: a.body.category } : {}) }); return { success: true } } if (f && a.method === 'DELETE') s.flows.splice(s.flows.indexOf(f), 1); return { success: true } });
  on(`^GET ${G}(91|888)\\d*$`, a => ({ id: idOf(a), preview: { preview_url: `https://business.facebook.com/wa/manage/flows/${idOf(a)}/preview/?token=x`, expires_at: '2027-05-21T11:18:09+0000' } }));
  on(`^POST ${G}\\d+/unpause$`, a => { const t = s.templates.find(x => x.id === idOf(a)); if (t) t.status = 'APPROVED'; return { success: true } });
  on(`^GET ${W}/message_templates$`, () => ({ data: s.templates })); on(`^POST ${W}/message_templates/(un)?archive$`, () => ({ success: true }));
  on(`^POST ${W}/message_templates$`, a => { const id = String(++s.n), t = { id, name: a.body.name, language: a.body.language, category: s.kind || a.body.category, status: 'PENDING', components: a.body.components, rejected_reason: 'NONE', quality_score: { score: 'UNKNOWN' } }; s.templates.push(t); return { id, status: t.status, category: t.category } });
  on(`^DELETE ${W}/message_templates$`, a => { s.templates = s.templates.filter(t => t.id !== a.query.get('hsm_id')); return { success: true } });
  on(`^GET ${W}/flows$`, () => ({ data: s.flows })); on(`^POST ${W}/flows$`, a => { const id = String(++s.n); s.flows.push({ id, name: a.body.name, categories: a.body.categories, status: 'DRAFT', validation_errors: [] }); return { id, success: true, validation_errors: [] } });
  on(`^POST ${G}\\d+/assets$`, a => { const f = s.flows.find(x => x.id === idOf(a)); if (f) f.status = 'DRAFT'; return { success: true, validation_errors: s.errors } }); on(`^POST ${G}\\d+/(publish|deprecate)$`, a => { const f = s.flows.find(x => x.id === idOf(a)); if (f) f.status = a.at.endsWith('publish') ? 'PUBLISHED' : 'DEPRECATED'; return { success: true } });
  F.answer(new RegExp(`^POST ${G}${META.app}/uploads$`), a => { s.uploads.push(a); return { id: 'upload:abc?sig=x1' } }); F.answer(new RegExp(`^POST ${G}upload:`), a => { s.uploads.push(a); return { h: '4::handle1' } });
  return s;
}
