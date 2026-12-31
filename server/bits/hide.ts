// Something that the person gets to read, but nobody in the conversation: a login code. The message holds dots, and the code lies next to it, sealed, until it was sent.
import { open } from '../crypto.ts';
export const HIDDEN = '••••••';
export function reveal(m: { body: string; contact_id: string; extra: any }) {
  if (!m.extra?.hide) return; const code = open(m.extra.hide, 'code:' + m.contact_id), put = (s: string) => String(s).replaceAll(HIDDEN, code);
  m.body = put(m.body || ''); const t = m.extra.template; if (t?.values) t.values = Object.fromEntries(Object.entries(t.values).map(([k, v]) => [k, put(v as string)]));
}
