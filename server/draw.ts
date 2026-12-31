// The drawing of pages, emails and forms is written once, for the browser. The server runs the same files, so what somebody designs is what visitors get.
import { readFileSync } from 'node:fs';

const file = (n: string) => readFileSync(new URL(`../web/js/${n}.js`, import.meta.url), 'utf8');
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
type Shared = { san(h: unknown): string; txt(h: unknown): string; safeUrl(u: unknown): string; docHTML(d: any, o?: any): string; mailHTML(d: any, o: any): string; mailText(d: any): string; themeOf(t: any): any; ff(n: string): string; RESP: string; miniForm(b: any): any; checkForm(doc: any, answers: any): { errors: Record<string, string>; answers: { id: string; q: string; a: any; t: string }[]; score: number; total: number | null }; LAY: Set<string>; DIT: Record<string, string[]> };
export const draw: Shared = new Function('esc', file('draw') + '\n' + file('fields') + '\nreturn { san, txt, safeUrl, docHTML, mailHTML, mailText, themeOf, ff, RESP, miniForm, checkForm, LAY, DIT }')(esc);
