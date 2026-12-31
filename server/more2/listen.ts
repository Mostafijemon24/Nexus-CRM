// Speaking instead of typing in a browser that cannot turn speech into words itself, and always in accounts in health mode, because browsers send the sound to the company that made them.
import type { FastifyInstance } from 'fastify';
import { tx } from '../db.ts';
import { account, fail, limit } from '../http.ts';
import { hipaaOf } from '../law/hipaa.ts';
import { OutError } from '../out.ts';
import { hears, words } from '../wavoice/speech.ts';

export default async function (app: FastifyInstance) {
  const P = '/api/accounts/:acc/ai/listen';
  app.get(P, async r => { const c = await account(r), at = { agency: c.agency.id, account: c.account.id }; return { can: !!await hears(at).catch(() => null), only: !!await tx(c.scope, q => hipaaOf(q, c.account.id)) } });
  /** 16,000 samples a second, up to two minutes. The sound is not kept. */
  app.post(P, { bodyLimit: 6 * 1024 * 1024 }, async r => {
    const c = await account(r), at = { agency: c.agency.id, account: c.account.id }, b = r.body as any, d = Buffer.from(String(b?.sound || ''), 'base64'), lang = /^[a-z]{2}(-[A-Z]{2})?$/.test(b?.lang || '') ? b.lang : 'en'; if (d.length < 6400) fail(400, 'Nothing was heard. Speak a little longer.'); if (d.length > 16_000 * 2 * 125) fail(413, 'This is too long. Speak for up to two minutes.'); await limit('listen:' + c.me.id, 60, 10);
    const p = await hears(at) || fail(409, 'Connect Deepgram or OpenAI first'), x = new Int16Array(d.length >> 1); for (let i = 0; i < x.length; i++) x[i] = d.readInt16LE(i * 2);
    try { return { text: await words(at, p, x, lang) } } catch (e) { if (e instanceof OutError) return fail(502, e.message); throw e }
  });
}
