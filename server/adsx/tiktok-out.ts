// Sending on TikTok. A message goes to a conversation, not to a person, and only somebody who wrote first has one.
import { connection } from '../connections.ts';
import { good, out } from '../out.ts';
import type { At } from '../talk.ts';
import { tik, TikError } from './net.ts';

/** How many messages may follow one message of a customer, and for how many hours. */
export const TK_MOST = 10, TK_HOURS = 48;
export const tkUse = async (at: At) => await connection(at, 'ax_tiktok') || (() => { throw new TikError('TikTok is not connected any more') })();
/** Buttons and links do not exist there, so they stand under the text. */
export const tkText = (body: string, x: any) => [body, ...(x?.buttons || x?.list?.rows || []).map((b: any) => `- ${b.title}`), x?.link ? `${x.link.title}: ${x.link.url}` : ''].filter(Boolean).join('\n').slice(0, 6000);
export async function sendTik(at: At, m: any, talk: string | null, files: { name: string; type: string; data: Buffer }[]): Promise<{ provider: string }> {
  if (!talk) throw new TikError('This person has to write once more before you can answer here'); const u = await tkUse(at), base = { business_id: m.ours, recipient_type: 'CONVERSATION', recipient: talk }, f = files[0]; let more: any = { message_type: 'TEXT', text: { body: tkText(m.body, m.extra) } };
  if (f) {
    const c = await tik(u, 'business/message/capabilities/get/', { get: { business_id: m.ours, conversation_id: talk, conversation_type: 'SINGLE', capability_types: ['IMAGE_SEND'] } }), list = c.capability_infos || c.capabilities || c.list || []; if (Array.isArray(list) && list.some((x: any) => x.capability_type === 'IMAGE_SEND' && x.capability_result === false)) throw new TikError('TikTok does not allow pictures in this conversation');
    const b = new FormData(); b.append('business_id', m.ours); b.append('media_type', 'IMAGE'); b.append('file', new Blob([new Uint8Array(f.data)], { type: f.type }), f.name); more = { message_type: 'IMAGE', image: { media_id: String((await tik(u, 'business/message/media/upload/', { body: b })).media_id) } };
  }
  const d = await tik(u, 'business/message/send/', { json: { ...base, ...more } }); return { provider: String(d.message?.message_id || d.message_id || `tiktok:${m.id}`) };
}
/** A picture that somebody sent. */
export async function tkFile(at: At, o: { business: string; talk: string; message: string; media: string }) {
  const url = (await tik(await tkUse(at), 'business/message/media/download/', { json: { business_id: o.business, conversation_id: o.talk, message_id: o.message, media_id: o.media, media_type: 'IMAGE' } })).download_url; if (!/^https:\/\//.test(String(url || ''))) throw new TikError('The file could not be fetched'); const r = await out(url, { ms: 60_000 }); good(r, 'The file could not be fetched'); return { type: String(r.headers.get('content-type') || 'image/jpeg').split(';')[0]!, data: r.data };
}
