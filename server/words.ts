// The few sentences the server itself writes to customers, in their language. The translations are the same files the screens use.
import { existsSync, readFileSync } from 'node:fs';

const books: Record<string, Record<string, string>> = { en: {} };
export const LANGS = ['en', 'bn', 'hi', 'es', 'de', 'ar', 'fr', 'pt', 'ur', 'id', 'zh'];
const book = (l: string) => books[l] ??= (() => { const f = new URL(`../web/js/lang/${l}.js`, import.meta.url); if (!LANGS.includes(l) || !existsSync(f)) return {}; const s = readFileSync(f, 'utf8'); return JSON.parse(s.slice(s.indexOf('={') + 1, s.lastIndexOf('}') + 1)) })();
export const t = (lang: string, s: string) => book(lang)[s] || s;
export const langOf = (v: unknown, or = 'en') => LANGS.includes(String(v)) ? String(v) : or;
const LOCALE: Record<string, string> = { en: 'en-GB', bn: 'bn-BD-u-nu-latn', ar: 'ar-u-nu-latn', ur: 'ur-u-nu-latn', hi: 'hi-u-nu-latn' };
export const moment = (at: Date, zone: string, lang: string) => new Intl.DateTimeFormat(LOCALE[lang] || lang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short', timeZone: zone }).format(at);
