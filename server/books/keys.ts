// The keys of our own app, with the number of the row they stand in.
import type { At } from '../connections.ts';
import { open } from '../crypto.ts';
import { tx } from '../db.ts';

export const appKeysId = (at: At, provider: string) => tx({ scope: 'account', agency: at.agency, account: at.account! }, async q => { const k = await q.one('select id, client_id, secret_enc from app_keys where provider = $1 order by agency_id is null limit 1', [provider]); return k ? { key: k.id as string, id: k.client_id as string, secret: open(k.secret_enc, 'app:' + k.id) } : null });
