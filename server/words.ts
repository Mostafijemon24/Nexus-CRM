// The few sentences the server itself writes to customers, in their language. The translations are the same files the screens use.
import { existsSync, readFileSync } from 'node:fs';

const books: Record<string, Record<string, string>> = { en: { Cancelled: 'Canceled', Cheque: 'Check' } }; // two names the database keeps in the other spelling
export const LANGS = ['en', 'bn', 'hi', 'es', 'de', 'ar', 'fr', 'pt', 'ur', 'id', 'zh'];
const book = (l: string) => books[l] ??= (() => { const f = new URL(`../web/js/lang/${l}.js`, import.meta.url); if (!LANGS.includes(l) || !existsSync(f)) return {}; const s = readFileSync(f, 'utf8'); return JSON.parse(s.slice(s.indexOf('={') + 1, s.lastIndexOf('}') + 1)) })();
const NUM = /\d[\d.,:]*\d|\d/g;
/** In the books numbers are written as #. */
export const t = (lang: string, s: string) => { const b = book(lang), v = b[s]; if (v || !/\d/.test(s)) return v || s; const n = s.match(NUM) || []; let i = 0; return b[s.replace(NUM, '#')]?.replace(/#/g, () => n[i++] ?? '') || s; };
export const langOf = (v: unknown, or = 'en') => LANGS.includes(String(v)) ? String(v) : or;
const LOCALE: Record<string, string> = { en: 'en-US', bn: 'bn-BD-u-nu-latn', ar: 'ar-u-nu-latn', ur: 'ur-u-nu-latn', hi: 'hi-u-nu-latn' };
export const moment = (at: Date, zone: string, lang: string) => new Intl.DateTimeFormat(Object.hasOwn(LOCALE, lang) ? LOCALE[lang] : lang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short', timeZone: zone }).format(at);
