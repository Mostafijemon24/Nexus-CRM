// Looks at a form before it goes online: sizes, rules, formulas and patterns. Says in plain words what is wrong, so nothing breaks later in front of visitors.
import { draw } from '../draw.ts';
import { fail } from '../http.ts';

const MOST = { questions: 500, pages: 100, rules: 200, conditions: 2000 };
/** Everything that would go wrong. Empty when the form is fine. */
export function problems(d: any): string[] {
  const o: string[] = [], all = draw.fall(d), sub = all.flatMap((f: any) => f.sub || []), ids = new Set<string>(), pages = (d.pages || []) as any[]; let conds = 0;
  if (all.length > MOST.questions) o.push(`A form may have ${MOST.questions} questions`); if (pages.length > MOST.pages) o.push(`A form may have ${MOST.pages} pages`);
  for (const f of all) { const n = String(f.l || f.id).slice(0, 60); if (!/^[\w-]{1,60}$/.test(String(f.id))) o.push('A question has no number of its own'); else if (ids.has(f.id)) o.push(`Two questions have the same number: ${n}`); ids.add(f.id); if (f.t === 'group' && !(f.sub || []).length) o.push(`The group “${n}” has no questions yet`); if (f.t === 'shop' && !(f.items || []).length) o.push(`“${n}” has no products yet`) }
  for (const f of [...all, ...sub]) { const n = String(f.l || f.id).slice(0, 60); if (f.pt === 'own' && f.re) { try { new RegExp(`^(?:${f.re})$`, 'u') } catch { o.push(`The pattern of “${n}” is not right`) } if (String(f.re).length > 300) o.push(`The pattern of “${n}” is too long`) } if (f.t === 'calc' && f.calc === 'own') { try { const names = [...String(f.fx || '').matchAll(/\{(\w+)(?:\.\w+)?\}/g)].map(m => m[1]!); draw.foParse(f.fx); for (const x of names) if (!all.some((y: any) => y.id === x) && !['score', 'total', 'today'].includes(x)) o.push(`The calculation “${n}” uses a question that is gone`) } catch { o.push(`The calculation “${n}” is not complete`) } } }
  const rules = Array.isArray(d.rules) ? d.rules.filter((r: any) => r && !r.off) : []; if (rules.length > MOST.rules) o.push(`A form may have ${MOST.rules} rules`); const known = (x: unknown) => ids.has(String(x)) || pages.some(p => p.id && p.id === x);
  const walk = (g: any, no: number, deep = 0): void => { if (deep > 6) { o.push(`Rule ${no}: too many groups inside each other`); return } for (const c of Array.isArray(g?.if) ? g.if : []) if (Array.isArray(c?.if)) walk(c, no, deep + 1); else { conds++; if (!['score', 'total'].includes(c?.f) && !ids.has(String(c?.f))) o.push(`Rule ${no} asks about a question that is gone`); else if (!draw.foOPS.includes(c.op)) o.push(`Rule ${no} is not complete`) } };
  rules.forEach((r: any, i: number) => { walk(r, i + 1); if (!r.if?.length) o.push(`Rule ${i + 1} has no condition yet`); const l = draw.foActs(r); if (!l.length) o.push(`Rule ${i + 1} does nothing yet`); for (const a of l) { if (!Object.hasOwn(draw.foDO, a?.k)) o.push(`Rule ${i + 1} is not complete`); else if (['show', 'hide', 'require', 'free', 'disable', 'set', 'drop', 'jump'].includes(a.k) && (![].concat(a.to || []).length || [].concat(a.to || []).some((x: unknown) => !known(x)))) o.push(`Rule ${i + 1} changes a question or page that is gone`) } });
  if (conds > MOST.conditions) o.push(`A form may have ${MOST.conditions} conditions`); return [...new Set(o)].slice(0, 20);
}
export const checkDoc = (d: any) => { const l = problems(d); if (l.length) fail(409, l.slice(0, 3).join('. ') + '.') };
