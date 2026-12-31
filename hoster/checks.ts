// Everything that comes in from outside is checked here, against what is allowed and not against what is known to be bad.
export class Bad extends Error { status: number; constructor(m: string, status = 400) { super(m); this.status = status } }
const no = (m: string, s = 400): never => { throw new Bad(m, s) }, str = (v: unknown) => typeof v === 'string' ? v : '';
export const siteId = (v: unknown) => /^[0-9a-f]{16}$/.test(str(v)) ? v as string : no('This site number is not right', 404);
export const uuid = (v: unknown) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(str(v)) ? v as string : no('This number is not right', 404);
export const host = (v: unknown) => { const s = str(v).toLowerCase(); return s.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(s) ? s : no('This address is not right') };
/** The name of a plugin or a theme. Never begins with a dash, so it cannot be an option of a command. */
export const slug = (v: unknown) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(str(v)) && !str(v).includes('..') ? v as string : no('This name is not right');
export const locale = (v: unknown) => /^[a-z]{2,3}(_[A-Z]{2})?(_[a-z0-9]{2,12})?$/.test(str(v)) ? v as string : no('This language is not known');
export const prefix = (v: unknown) => /^[A-Za-z0-9_]{1,40}$/.test(str(v)) ? v as string : no('This table prefix is not right');
export const whole = (v: unknown, min: number, max: number, what: string) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : no(`${what} is not right`) };
export const one = <T extends string>(v: unknown, l: readonly T[], what: string): T => l.includes(v as T) ? v as T : no(`${what} is not right`);
export const words = (v: unknown, max: number, what: string) => { const s = str(v).trim(); return s && s.length <= max && !/[\0-\x08\x0b-\x1f\x7f]/.test(s) ? s : no(`${what} is not right`) };
export const login = (v: unknown) => /^[a-zA-Z0-9][a-zA-Z0-9._@-]{2,59}$/.test(str(v)) ? v as string : no('This login name is not right');
export const mail = (v: unknown) => /^[^\s@<>"',;\\-][^\s@<>"',;\\]*@[^\s@<>"',;\\]+\.[^\s@<>"',;\\]{2,}$/.test(str(v)) && str(v).length < 255 ? v as string : no('This email address is not right');
/** A place inside the files of a site, from the top of the website. Comes back without slashes at the ends. */
export const path = (v: unknown, empty = false) => {
  const s = str(v).replace(/^\/+|\/+$/g, ''); if (!s) return empty ? '' : no('Choose a file or a folder'); if (s.length > 500 || /[\0-\x1f\x7f\\]/.test(s)) return no('This name is not right');
  const l = s.split('/'); if (l.some(x => !x || x === '.' || x === '..' || Buffer.byteLength(x) > 200)) return no('This name is not right'); return l.join('/');
};
const OURS = /^(wp-config\.php|\.nexus-in.*|wp-content\/mu-plugins(\/nexus-connect\.php)?|wp-content|wp-admin|wp-includes)$/i;
/** What people may look at but not change or delete: without it the site or its link with the CRM breaks. */
export const change = (v: unknown) => { const p = path(v); return OURS.test(p) || /^(wp-admin|wp-includes)\//i.test(p) ? no('This file belongs to WordPress itself and cannot be changed here') : p };
/** Text inside a page of the front door. */
export const html = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
