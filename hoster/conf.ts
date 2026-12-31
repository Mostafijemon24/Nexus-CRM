// Settings of the service for WordPress sites. Everything comes from environment variables; see docs/WORDPRESS.md.
import { hkdfSync } from 'node:crypto';

const pick = (k: string, or: string, ok: RegExp) => { const v = process.env[k] || or; if (!ok.test(v)) throw new Error(`${k} is not right: ${v}`); return v };
const V = /^[\w.-]{1,60}$/;
export type Conf = ReturnType<typeof conf>;
export const conf = (o: Partial<{ key: string; zone: string; data: string; gate: string; tls: boolean; scheme: string }> = {}) => {
  const key = o.key ?? process.env.HOSTER_KEY ?? ''; if (key.length < 32) throw new Error('HOSTER_KEY is missing. It must have 32 characters or more.');
  return {
    key, /** Free addresses end with this. */ zone: (o.zone ?? pick('HOSTER_ZONE', 'sites.localhost', /^[a-z0-9.-]+$/)).toLowerCase(), data: o.data ?? pick('HOSTER_DATA', '/data', /^\/[\w./-]+$/), /** Shared with the front door: its settings and the list of addresses. */ gate: o.gate ?? pick('HOSTER_GATE', '/wpgate', /^\/[\w./-]+$/),
    /** true: this server has no other front door, so ours takes the ports 80 and 443 and gets the certificates. */ tls: o.tls ?? process.env.HOSTER_TLS === 'on', scheme: o.scheme ?? pick('HOSTER_SCHEME', 'https', /^https?$/),
    front: pick('HOSTER_FRONT', 'nexus_wpfront', V), gateVolume: pick('HOSTER_GATE_VOLUME', 'nexus_wpgate', V), self: pick('HOSTER_SELF', 'wh-hoster', V), port: Number(process.env.HOSTER_PORT || 4100),
    wordpress: pick('HOSTER_WORDPRESS', '7.2.0', /^\d+(\.\d+){1,2}$/), cli: pick('HOSTER_CLI', '3.0.1', /^\d+(\.\d+){1,2}$/), mariadb: pick('HOSTER_MARIADB', '11.8.10', V), caddy: pick('HOSTER_CADDY', '2.11.9', V), php: ['8.2', '8.3', '8.4', '8.5'], phpNow: '8.3',
    /** First two parts of the inner addresses of the sites. Every site gets 16 of them. */ net: pick('HOSTER_NET', '10.213', /^(10\.\d{1,3}|172\.(1[6-9]|2\d|3[01]))$/), /** The network of the video server beside us, as three numbers. No site gets an address in there. */ video: pick('VIDEO_NET', '10.213.47', /^\d{1,3}(\.\d{1,3}){2}$/), /** Megabytes for the shared database. */ dbMemory: Number(process.env.HOSTER_DB_MEMORY || 1024),
    /** Known only here: with it this service looks past the maintenance page. */ peek: Buffer.from(hkdfSync('sha256', key, 'nexus', 'peek', 18)).toString('hex'),
  };
};
