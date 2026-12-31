import type { Q } from '../db.ts';
import { homeOf, type At } from '../fill.ts';
import type { Skin } from './look.ts';

/** The look of one business, with its own logo and colour when it has them. */
export async function homeSkin(q: Q, at: At): Promise<Skin | undefined> {
  const h = await homeOf(q, at), i = h.profile.inside || {}, l: any = h.look || {}, g = await q.one('select name, brand from agencies where id = $1', [at.agency]); if (i.plain) return undefined; const own = /^\/a\/[\w-]{36}$/.test(l.logo || '');
  return { name: h.name, color: h.profile.color || l.c || g?.brand?.color, logo: own ? h.base + l.logo : null, foot: [[h.profile.address, h.profile.city].filter(Boolean).join(', ').replace(/\s*\n\s*/g, ', '), h.profile.phone, h.profile.website].filter(Boolean) };
}
