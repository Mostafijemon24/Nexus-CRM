// Where the modules of the program say what they bring. This file imports nothing of the program, so every other file may use it.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export type Link = { to: string; need?: true };
export type Place = { agency: string; account: string };
export type Module = {
  /** Backups: the name of a part as people see it, and its tables, parents before children. */
  parts?: Record<string, string[]>;
  /** Tables that the restore must put back before contacts, because contacts point to them. */
  first?: Record<string, string[]>;
  /** Columns that must be the only one of their kind. slug: gets a short ending when it is taken. code: gets a new one. */
  unique?: Record<string, Record<string, 'slug' | 'code'>>;
  /** Which row each column points to. need: without that row this one is left out of a restore; otherwise only the link is left empty. */
  links?: Record<string, Record<string, Link>>;
  /** Tables whose numbers are also named inside JSON of designs, automations and so on. */
  named?: string[];
  /** JSON columns in which such numbers stand. */
  inside?: string[];
  /** A ledger: a restore never takes away or changes what is there. */
  keep?: string[];
  /** Columns with a number from somewhere else that has no table link. */
  ids?: string[];
  /** Automations: something that happens and can start one. Send it with the database function emit(agency, account, kind, contact, data). */
  starts?: string[];
  /** Which thing an event is about, so that the same person can be on the way twice for two different things. */
  about?: Record<string, string>;
  /** Automations: whether the settings of a start fit what happened. Without it every start of that kind fits. */
  fits?: Record<string, (node: any, data: any) => boolean>;
  /** Automations: things a step can do. The same shape as in server/flows.ts. */
  steps?: Record<string, (c: any) => Promise<any>>;
  /** Automations: what is missing in a step before it can be turned on. */
  wrong?: Record<string, (node: any) => string | null>;
  /** Work of the background program, about every 20 seconds. Each one never runs twice at the same time. */
  rounds?: Record<string, () => Promise<unknown>>;
  /** Work of the background program once an hour. */
  hourly?: Record<string, () => Promise<unknown>>;
  /** The part of a plan that a path under /api/accounts/:acc/ belongs to. */
  paths?: [RegExp, string][];
  /** First words of public addresses, like 'help' for /help/... They also work on a client's own web address. */
  open?: string[];
  /** Public addresses that may be shown inside other websites. */
  frames?: RegExp;
  /** Looks at every address that a client's own website is asked for, before its pages. Returns true when it answered. */
  before?: (r: FastifyRequest, p: FastifyReply, at: Place, path: string) => Promise<boolean>;
  /** The same, but also asked for addresses that modules use themselves, such as /blog/...: redirects of an old website come first. */
  early?: Module['before'];
  /** Whether an address belongs to this module, so that the front door may get a certificate for it. */
  hosts?: (host: string) => Promise<boolean>;
  /** A visitor became known: they sent a form, booked or started to pay. Reads where they came from. */
  came?: (q: any, at: Place, r: FastifyRequest, o: { contact: string; page?: string | null; order?: string | null }) => Promise<unknown>;
  /** What the team can be told about: key and name. */
  notices?: Record<string, string>;
  /** Tables that are left out of backups on purpose: logins, counters, news. Say why in a comment. */
  skip?: string[];
  /** What the page of a contact shows from this module, or null when there is nothing. title is a plain English text. go opens the screen. */
  cards?: Record<string, (q: any, at: Place, contact: string) => Promise<Card | null>>;
  /** Pages that can go with a message as a PDF file: gives the finished page of one thing, or null when it is gone. */
  pdfs?: Record<string, (q: any, at: Place, id: string) => Promise<string | null>>;
  /** Parts of the customer's own page. show returns HTML that is already safe, or null when there is nothing. */
  portal?: { id: string; title: string; icon?: string; show: (q: any, at: Place, contact: string, o: { lang: string; /** the address of the customer page */ base: string; /** what stands after the id of this part in the address */ path?: string[] }) => Promise<string | null> }[];
};
export type Card = { title: string; icon?: string; go?: string; rows: { text: string; note?: string; go?: string; state?: string; /** when text is a text of the program and not of a person */ tr?: true }[] };
export const SKIP = new Set<string>(['connections', 'notices', 'notice_prefs']), CARDS: NonNullable<Module['cards']> = {}, PDFS: NonNullable<Module['pdfs']> = {};
export const PARTS: Record<string, string[]> = {}, TABLES: string[] = [], LINKS: Record<string, Record<string, Link>> = {}, NAMED = new Set<string>(), INSIDE = new Set<string>(), KEEP = new Set<string>(), UNIQUE: Record<string, Record<string, 'slug' | 'code'>> = {}, OTHER_IDS = new Set<string>();
export const STARTS: Record<string, string> = {}, ABOUT: Record<string, string> = {}, FITS: Record<string, (n: any, d: any) => boolean> = {}, STEPS: Record<string, (c: any) => Promise<any>> = {}, WRONG: Record<string, (n: any) => string | null> = {};
export const ROUNDS: Record<string, () => Promise<unknown>> = {}, HOURLY: Record<string, () => Promise<unknown>> = {}, PATHS: [RegExp, string][] = [], OPENS = new Set<string>(), FRAMES: RegExp[] = [], BEFORE: NonNullable<Module['before']>[] = [], EARLY: NonNullable<Module['before']>[] = [], CAME: NonNullable<Module['came']>[] = [], NOTICES: Record<string, string> = {}, PORTAL: NonNullable<Module['portal']> = [], HOSTS: NonNullable<Module['hosts']>[] = [];
export const ROUTES: ((app: FastifyInstance) => Promise<void>)[] = [];
/** Called where a visitor becomes a contact. */
export const came: NonNullable<Module['came']> = async (q, at, r, o) => { for (const f of CAME) await f(q, at, r, o) };
const more = <T extends object>(to: T, from?: T) => { for (const k of Object.keys(from || {})) if (k in to) throw new Error(`Two modules bring ${k}`); Object.assign(to, from) };
export function register(m: Module, routes?: (app: FastifyInstance) => Promise<void>) {
  for (const [k, l] of Object.entries(m.parts || {})) { (PARTS[k] ??= []).push(...l); TABLES.push(...l) } for (const [k, l] of Object.entries(m.first || {})) { (PARTS[k] ??= []).unshift(...l); TABLES.unshift(...l) } more(UNIQUE, m.unique); for (const [t, l] of Object.entries(m.links || {})) more(LINKS[t] ??= {}, l); for (const x of m.named || []) NAMED.add(x); for (const x of m.inside || []) INSIDE.add(x); for (const x of m.keep || []) KEEP.add(x); for (const x of m.ids || []) OTHER_IDS.add(x);
  more(STARTS, m.starts && Object.fromEntries(m.starts.map(x => [x, x]))); more(ABOUT, m.about); more(FITS, m.fits); more(STEPS, m.steps); more(WRONG, m.wrong); more(ROUNDS, m.rounds); more(HOURLY, m.hourly); more(NOTICES, m.notices); more(CARDS, m.cards); more(PDFS, m.pdfs); for (const x of m.skip || []) SKIP.add(x);
  PATHS.push(...m.paths || []); for (const x of m.open || []) OPENS.add(x); if (m.frames) FRAMES.push(m.frames); if (m.before) BEFORE.push(m.before); if (m.early) EARLY.push(m.early); if (m.came) CAME.push(m.came); if (m.hosts) HOSTS.push(m.hosts); PORTAL.push(...m.portal || []); if (routes) ROUTES.push(routes);
}
