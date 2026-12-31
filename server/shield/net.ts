// Addresses on the internet: how they are written, which belong together, and who the visitor behind a proxy really is.
import { BlockList, isIP } from 'node:net';
import type { IncomingMessage } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';

/** One way to write each address. An IPv4 address inside an IPv6 one is the IPv4 address. */
export function tidyIp(v: unknown): string {
  let s = String(v ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, ''); const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s); if (m) s = m[1]!; return isIP(s) ? s : '';
}
/** The eight parts of an IPv6 address, written out. */
const parts = (ip: string): string[] => { const v4 = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip); if (v4) ip = v4[1]! + (Number(v4[2]) * 256 + Number(v4[3])).toString(16) + ':' + (Number(v4[4]) * 256 + Number(v4[5])).toString(16); const [a, b] = ip.split('::'), l = a ? a.split(':') : [], r = b ? b.split(':') : []; return ip.includes('::') ? [...l, ...Array(8 - l.length - r.length).fill('0'), ...r] : l };
const cut = (ip: string, bits: number) => parts(ip).slice(0, bits / 16).map(x => parseInt(x, 16).toString(16)).join(':') + `::/${bits}`;
/** What counts as one visitor. One IPv6 customer owns at least a whole /64, so a single address says nothing there. */
export const netOf = (ip: string) => isIP(ip) === 6 ? cut(ip, 64) : ip;
/** The next larger group: a customer with 65,536 such networks must not count as 65,536 visitors. */
export const wideOf = (ip: string) => isIP(ip) === 6 ? cut(ip, 48) : '';

/** An address or a range such as 203.0.113.0/24. Empty when it is neither. */
export function tidyNet(v: unknown): string {
  const [a, b, c] = String(v ?? '').trim().split('/'), ip = tidyIp(a), f = isIP(ip); if (!f || c !== undefined) return ''; if (b === undefined) return ip; if (!/^\d{1,3}$/.test(b) || Number(b) > (f === 4 ? 32 : 128)) return '';
  if (Number(b) === (f === 4 ? 32 : 128)) return ip; if (f === 4) { const n = ip.split('.').reduce((x, y) => x * 256 + Number(y), 0), k = 2 ** (32 - Number(b)), z = Math.floor(n / k) * k; return [24, 16, 8, 0].map(s => Math.floor(z / 2 ** s) % 256).join('.') + '/' + Number(b) }
  let left = Number(b); return parts(ip).map(x => { const k = Math.max(0, Math.min(16, left)); left -= 16; return (parseInt(x, 16) & (0xffff << (16 - k)) & 0xffff).toString(16) }).join(':') + '/' + Number(b);
}
export type Nets = { has: (ip: string) => boolean; n: number };
export function nets(l: Iterable<string>): Nets {
  const b = new BlockList(); let n = 0; for (const x of l) { const t = tidyNet(x); if (!t) continue; const [a, p] = t.split('/'), f = isIP(a!) === 4 ? 'ipv4' : 'ipv6'; n++; if (p === undefined) b.addAddress(a!, f); else b.addSubnet(a!, Number(p), f) }
  return { n, has: ip => { const f = isIP(ip); return !!f && n > 0 && b.check(ip, f === 4 ? 'ipv4' : 'ipv6') } };
}
/** Addresses inside our own network. */
export const INSIDE = nets(['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '::1', 'fc00::/7', 'fe80::/10']);
/** From github.com/cloudflare/cloudflare-docs, support/troubleshooting/restoring-visitor-ips/restoring-original-visitor-ips.mdx. The owner can write in newer ones. */
export const CLOUDFLARE = ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22', '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'];

/** The protection in front of the server. It tells the address of the visitor in a header. Anybody can send such a header, so it only counts from its own addresses and with the secret word that only our own account there adds. */
export type Edge = { kind: 'none' | 'cloudflare' | 'other'; header: string; nets: string[]; secret: string };
export const NO_EDGE: Edge = { kind: 'none', header: '', nets: [], secret: '' };
let edge: Edge = NO_EDGE, from = nets([]), word = Buffer.alloc(0); export const sawEdge = { at: 0, bare: 0, good: 0 };
const cf = nets(CLOUDFLARE), hash = (s: string) => createHash('sha256').update(s).digest();
export function setEdge(e: Edge) { edge = e; from = nets(e.kind === 'cloudflare' ? [...CLOUDFLARE, ...e.nets] : e.kind === 'other' ? e.nets : []); word = hash(e.secret) }
export const SECRET = 'x-nexus-edge';
const h = (r: IncomingMessage, k: string) => { const v = r.headers[k]; return Array.isArray(v) ? v[0] || '' : v || '' };
/** Whether this address is a proxy that many visitors share. It is never shut out. */
export const shared = (ip: string) => from.has(ip) || cf.has(ip) || INSIDE.has(ip);

/** Which neighbours may say whom they pass on. on: only machines in our own network (Caddy beside us). A list: exactly those. */
let was = '', listed = nets([]); const door = (ip: string) => { const t = String(process.env.TRUST_PROXY || '').trim(); if (/^(on|\d+)$/i.test(t)) return INSIDE.has(ip); if (t !== was) { was = t; listed = nets(/^off$/i.test(t) ? [] : t.split(/[\s,]+/)) } return listed.has(ip) };
/** The address of the visitor. x-forwarded-for: only its last entry was written by our own front door, everything before it was sent by the visitor. */
export function whoIs(r: IncomingMessage, trust = door): string {
  let ip = tidyIp(r.socket?.remoteAddress) || '0.0.0.0'; if (trust(ip)) ip = tidyIp(h(r, 'x-forwarded-for').split(',').pop()) || ip;
  if (cf.has(ip) && h(r, 'cf-connecting-ip')) sawEdge.at = Date.now();
  if (edge.kind !== 'none' && from.has(ip)) { const said = h(r, SECRET), ok = edge.secret && said && timingSafeEqual(hash(said), word), real = ok ? tidyIp(h(r, edge.kind === 'cloudflare' ? 'cf-connecting-ip' : edge.header).split(',').pop()) : ''; if (real) { sawEdge.good = Date.now(); ip = real } else sawEdge.bare = Date.now() }
  return ip;
}
/** Before anything else reads the request: one header with the one right address, and none of the others that a visitor could have made up. */
export function clear(r: IncomingMessage, trust = door) { const ip = whoIs(r, trust); r.headers['x-forwarded-for'] = ip; delete r.headers['x-forwarded-host']; delete r.headers['x-forwarded-proto']; delete r.headers[SECRET] }
