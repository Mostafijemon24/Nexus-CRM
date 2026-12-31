// Reads iCalendar files (RFC 5545): events with repeats, exceptions and time zones, as the single times they stand for.
const DAY = 86400_000, HOUR = 3600_000;
export type Line = { name: string; p: Record<string, string>; v: string };
export type Part = { kind: string; lines: Line[]; parts: Part[] };
/** One time of one entry. day: from and to are days, and to is the day after the last one. */
export type Time = { id: string; day: boolean; from: string; to: string; title: string; free: boolean; gone: boolean };
type Wall = number; // the clock on the wall, written as if it were UTC
type Zone = (w: Wall) => number;

export function readIcs(text: string): Part {
  const root: Part = { kind: '', lines: [], parts: [] }, open = [root];
  for (const l of text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n')) {
    let i = 0, q = false; for (; i < l.length; i++) { if (l[i] === '"') q = !q; else if (l[i] === ':' && !q) break } if (i >= l.length) continue;
    const [n, ...ps] = l.slice(0, i).match(/(?:[^;"]|"[^"]*")+/g) || [''], name = n!.toUpperCase(), v = l.slice(i + 1), here = open.at(-1)!;
    if (name === 'BEGIN') { if (open.length > 8) throw new Error('This calendar entry is not readable'); const p: Part = { kind: v.trim().toUpperCase(), lines: [], parts: [] }; here.parts.push(p); open.push(p) } else if (name === 'END') { if (open.length > 1) open.pop() }
    else here.lines.push({ name, v, p: Object.fromEntries(ps.map(x => { const k = x.indexOf('='); return [x.slice(0, k).toUpperCase(), x.slice(k + 1).replace(/^"|"$/g, '')] })) });
  } return root.parts.find(p => p.kind === 'VCALENDAR') || root;
}
export const textOf = (v: string) => v.replace(/\\([nN,;\\])/g, (_m, c) => /n/i.test(c) ? '\n' : c);
export const line = (p: Part, n: string) => p.lines.find(l => l.name === n);
const wall = (v: string): Wall => { const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)(\d\d))?/.exec(v.trim()); if (!m) throw new Error('This calendar entry has a time that is not readable'); return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] || 0), +(m[5] || 0), Math.min(59, +(m[6] || 0))) };
const isDay = (l: Line) => l.p.VALUE === 'DATE' || /^\d{8}$/.test(l.v.trim());
const length = (v: string) => { const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim()); return m ? (m[1] === '-' ? -1 : 1) * ((+(m[2] || 0) * 7 + +(m[3] || 0)) * DAY + +(m[4] || 0) * HOUR + +(m[5] || 0) * 60_000 + +(m[6] || 0) * 1000) : 0 };
const dayText = (w: Wall) => new Date(w).toISOString().slice(0, 10);

/* ---- Time zones ---- */
const clocks = new Map<string, Intl.DateTimeFormat | null>();
const clock = (z: string) => { let f = clocks.get(z); if (f === undefined) { try { f = new Intl.DateTimeFormat('en-US', { timeZone: z, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }) } catch { f = null } if (clocks.size > 600) clocks.clear(); clocks.set(z, f) } return f };
const offset = (f: Intl.DateTimeFormat, at: number) => { const p = Object.fromEntries(f.formatToParts(at).map(x => [x.type, +x.value])) as any; return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000 };
/** A time that comes twice in autumn is the first one; a time that spring leaves out counts from before the change. */
const named = (f: Intl.DateTimeFormat): Zone => w => { const a = offset(f, w - DAY), b = offset(f, w + DAY), l = [...new Set([a, b])].map(o => w - o).filter(u => offset(f, u) === w - u); return l.length ? Math.min(...l) : w - a };
const utc: Zone = w => w, hhmm = (v: string) => { const m = /^([+-])(\d\d)(\d\d)(\d\d)?$/.exec(v.trim()); return m ? (m[1] === '-' ? -1 : 1) * (+m[2]! * HOUR + +m[3]! * 60_000 + +(m[4] || 0) * 1000) : 0 };
/** A zone with a name of its own brings its rules along. */
function told(z: Part): Zone {
  const l = z.parts.filter(p => p.kind === 'STANDARD' || p.kind === 'DAYLIGHT').flatMap(p => { const s = line(p, 'DTSTART'); return s ? [{ p, start: wall(s.v), from: hhmm(line(p, 'TZOFFSETFROM')?.v || '+0000'), to: hhmm(line(p, 'TZOFFSETTO')?.v || '+0000') }] : [] }); if (!l.length) return utc;
  const known = new Map<string, number>();
  return w => { const k = dayText(w); let o = known.get(k + (w % DAY)); if (o === undefined) { let best = -Infinity; o = [...l].sort((a, b) => a.start - b.start)[0]!.from;
    for (const x of l) { if (x.start > w) continue; const r = line(x.p, 'RRULE'), all = [x.start, ...x.p.lines.filter(d => d.name === 'RDATE').flatMap(d => d.v.split(',').map(wall))]; if (r) all.push(...times(r.v, x.start, u => u - x.from, w - 800 * DAY, w)); for (const t of all) if (t <= w && t > best) { best = t; o = x.to } } if (known.size > 5000) known.clear(); known.set(k + (w % DAY), o) } return w - o };
}
const zoneOf = (cal: Part, id: string | undefined, own: Zone): Zone => {
  if (!id) return own; id = id.slice(0, 200); const z = cal.parts.find(p => p.kind === 'VTIMEZONE' && line(p, 'TZID')?.v.trim() === id);
  for (const n of [id, z && line(z, 'X-LIC-LOCATION')?.v.trim(), /([A-Z][A-Za-z_]+\/[A-Za-z_+\-/]+)$/.exec(id)?.[1]]) { const f = n && clock(n); if (f) return named(f) } return z ? told(z) : own;
};

/* ---- Repeats ---- */
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'], nums = (v?: string) => v ? v.split(',').map(Number).filter(Number.isInteger) : null;
/** The number of the week in its year (ISO 8601, with any first day of the week) and how many weeks that year has. */
const weekNo = (d: Wall, wk: number) => { const first = (y: number) => { const j = Date.UTC(y, 0, 4); return j - (new Date(j).getUTCDay() - wk + 7) % 7 * DAY }, y = new Date(d + (3 - (new Date(d).getUTCDay() - wk + 7) % 7) * DAY).getUTCFullYear(); return [Math.floor((d - first(y)) / DAY / 7) + 1, Math.round((first(y + 1) - first(y)) / DAY / 7)] as const };
/** All times of a rule between a and b. The first one is always start. */
export function times(rule: string, start: Wall, real: Zone, a: number, b: number): Wall[] {
  const r = Object.fromEntries(rule.toUpperCase().split(';').map(x => x.trim().split('=') as [string, string])), F = r.FREQ, every = Math.max(1, Math.floor(+r.INTERVAL!) || 1), count = r.COUNT ? +r.COUNT : Infinity, until = !r.UNTIL ? Infinity : /Z$/.test(r.UNTIL) ? wall(r.UNTIL) : r.UNTIL.length === 8 ? NaN : real(wall(r.UNTIL)), untilDay = r.UNTIL?.length === 8 ? wall(r.UNTIL) + DAY - 1 : Infinity;
  const s = new Date(start), sd = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()), months = nums(r.BYMONTH), mdays = nums(r.BYMONTHDAY), ydays = nums(r.BYYEARDAY), weeks = nums(r.BYWEEKNO), pos = nums(r.BYSETPOS), wk = Math.max(0, DAYS.indexOf(r.WKST || 'MO')), by = r.BYDAY ? r.BYDAY.split(',').map(x => { const m = /^([+-]?\d+)?([A-Z]{2})$/.exec(x.trim()); return { n: +(m?.[1] || 0), d: DAYS.indexOf(m?.[2] || '') } }) : null;
  const fits = (d: Wall) => {
    const x = new Date(d), y = x.getUTCFullYear(), m = x.getUTCMonth(), dm = x.getUTCDate(), wd = x.getUTCDay(), dim = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); if (months && !months.includes(m + 1)) return false; if (mdays && !mdays.includes(dm) && !mdays.includes(dm - dim - 1)) return false;
    const yd = Math.round((d - Date.UTC(y, 0, 1)) / DAY) + 1, len = Math.round((Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / DAY); if (ydays && !ydays.includes(yd) && !ydays.includes(yd - len - 1)) return false; if (weeks) { const [w, all] = weekNo(d, wk); if (!weeks.includes(w) && !weeks.includes(w - all - 1)) return false }
    if (by) { const inMonth = F === 'MONTHLY' || (F === 'YEARLY' && months), i = inMonth ? dm : yd, l = inMonth ? dim : len; if (!by.some(o => o.d === wd && (!o.n || !['MONTHLY', 'YEARLY'].includes(F!) || weeks || o.n === Math.ceil(i / 7) || o.n === -Math.ceil((l - i + 1) / 7)))) return false }
    // What the rule leaves open comes from the first time.
    if (F === 'YEARLY' && !by && !mdays && !ydays) { if (weeks) return wd === s.getUTCDay(); return dm === s.getUTCDate() && (!!months || m === s.getUTCMonth()) } if (F === 'MONTHLY' && !by && !mdays) return dm === s.getUTCDate(); if (F === 'WEEKLY' && !by) return wd === s.getUTCDay(); return true;
  };
  const step = { SECONDLY: 1000, MINUTELY: 60_000, HOURLY: HOUR }[F as string], small = [nums(r.BYHOUR), nums(r.BYMINUTE), nums(r.BYSECOND)] as const, clockTimes = step ? [] : (small[0] || [s.getUTCHours()]).flatMap(h => (small[1] || [s.getUTCMinutes()]).flatMap(m => (small[2] || [s.getUTCSeconds()]).map(c => h * HOUR + m * 60_000 + c * 1000))).sort((x, y) => x - y);
  const week0 = sd - (s.getUTCDay() - wk + 7) % 7 * DAY, period = (i: number): [Wall, Wall] => { const n = i * every; if (F === 'YEARLY') return [Date.UTC(s.getUTCFullYear() + n, 0, 1), Date.UTC(s.getUTCFullYear() + n + 1, 0, 1)]; if (F === 'MONTHLY') return [Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + n, 1), Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + n + 1, 1)]; if (F === 'WEEKLY') return [week0 + n * 7 * DAY, week0 + (n * 7 + 7) * DAY]; return [sd + n * DAY, sd + (n + 1) * DAY] };
  const size = step || ({ YEARLY: 366, MONTHLY: 31, WEEKLY: 7, DAILY: 1 } as Record<string, number>)[F!]! * DAY; if (!size) return start >= a && start <= b ? [start] : [];
  // Without a count nothing before the wanted time has to be gone through.
  const o: Wall[] = []; let n = 1, i = count === Infinity ? Math.max(0, Math.floor((a - start) / (size * every)) - 2) : 0; if (start >= a && start <= b) o.push(start);
  for (let turns = 0; turns < 60_000 && n < count && o.length < 3000; turns++, i++) {
    let l: Wall[] = []; if (step) { const t = start + i * every * step; if (t > b) break; const x = new Date(t); if (fits(Math.floor(t / DAY) * DAY) && (!small[0] || small[0].includes(x.getUTCHours())) && (!small[1] || small[1].includes(x.getUTCMinutes())) && (!small[2] || small[2].includes(x.getUTCSeconds()))) l = [t] }
    else { const [p, e] = period(i); if (p > b) break; for (let d = p; d < e; d += DAY) if (fits(d)) for (const c of clockTimes) l.push(d + c); if (pos) l = l.filter((_x, k) => pos.includes(k + 1) || pos.includes(k - l.length)) }
    for (const t of l) { if (t <= start) continue; if (t > untilDay || real(t) > until || n >= count) return o; n++; if (t > b) return o; if (t >= a) o.push(t) }
  } return o;
}

/** All times of the entry in one file between a and b. own: the zone for times that do not say one. me: the address of the person, to see what they declined. */
export function timesOf(text: string, own: string, a: number, b: number, me = ''): Time[] {
  const cal = readIcs(text), mine = clock(own) ? named(clock(own)!) : utc, ev = cal.parts.filter(p => p.kind === 'VEVENT' && line(p, 'DTSTART')), out: Time[] = [];
  const at = (l: Line) => { const day = isDay(l), w = wall(l.v), z = day ? utc : /Z$/i.test(l.v.trim()) ? utc : zoneOf(cal, l.p.TZID, mine); return { day, w, z, t: day ? w : z(w) } };
  const facts = (p: Part) => ({ title: textOf(line(p, 'SUMMARY')?.v || ''), gone: /^cancelled$/i.test(line(p, 'STATUS')?.v.trim() || ''), free: /^transparent$/i.test(line(p, 'TRANSP')?.v.trim() || '') || !!me && p.lines.some(l => l.name === 'ATTENDEE' && l.v.toLowerCase().replace(/^mailto:/, '').trim() === me.toLowerCase() && /^declined$/i.test(l.p.PARTSTAT || '')) });
  const span = (p: Part) => { const s = at(line(p, 'DTSTART')!), e = line(p, 'DTEND'), d = line(p, 'DURATION'), len = e ? at(e).t - s.t : d ? length(d.v) : s.day ? DAY : 0; return { s, len: Math.max(s.day ? DAY : 0, len) } };
  const put = (id: string, day: boolean, t: number, len: number, p: Part) => { if (t + len < a || t > b) return; const f = (x: number) => day ? dayText(x) : new Date(x).toISOString(); out.push({ id, day, from: f(t), to: f(t + len), ...facts(p) }) };
  const main = ev.find(p => !line(p, 'RECURRENCE-ID')), single = ev.filter(p => line(p, 'RECURRENCE-ID')), other = new Set(single.map(p => at(line(p, 'RECURRENCE-ID')!).t));
  if (main) {
    const { s, len } = span(main), none = main.lines.filter(l => l.name === 'EXDATE').flatMap(l => l.v.split(',').filter(Boolean).map(v => at({ ...l, v }))), off = new Set(none.map(x => x.t)), days = new Set(none.filter(x => x.day && !s.day).map(x => dayText(x.w)));
    const all = new Map<number, Wall>([[s.t, s.w]]); for (const l of main.lines) { if (l.name === 'RRULE') for (const w of times(l.v, s.w, s.day ? utc : s.z, a - len - 2 * DAY, b + 2 * DAY)) all.set(s.day ? w : s.z(w), w); if (l.name === 'RDATE') for (const v of l.v.split(',').filter(Boolean)) { const x = at({ ...l, v: v.split('/')[0]! }); all.set(x.t, x.w) } }
    for (const [t, w] of all) if (!off.has(t) && !days.has(dayText(w)) && !other.has(t)) put(t === s.t ? '' : new Date(t).toISOString(), s.day, t, len, main);
    for (const p of single) { const r = at(line(p, 'RECURRENCE-ID')!).t, x = span(p); put(r === s.t ? '' : new Date(r).toISOString(), x.s.day, x.s.t, x.len, p) }
  } else for (const p of single) { const x = span(p); put(new Date(at(line(p, 'RECURRENCE-ID')!).t).toISOString(), x.s.day, x.s.t, x.len, p) }
  return out;
}
