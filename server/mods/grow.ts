// Marketing and reputation: social posts, ads, search, prospects, campaign links, partners, reviews, the Google profile, competitors.
import { register } from '../registry.ts';
import { esc } from '../draw.ts';
import { homeOf } from '../fill.ts';
import { seal } from '../crypto.ts';
import { secretOf } from '../connections.ts';
import { tx } from '../db.ts';
import { out } from '../out.ts';
import { t } from '../words.ts';
import '../grow/services.ts';
import { conf, slugFor, SYS } from '../grow/base.ts';
import { THREADS } from '../grow/services.ts';
import social, { numbers, publish } from '../grow/social.ts';
import ads, { syncAll } from '../grow/ads.ts';
import seo, { checks, daily } from '../grow/seo.ts';
import partners, { came, earnings } from '../grow/partners.ts';
import reviews, { askStep, autos, bad, fine, fresh, pullAll, requests } from '../grow/reviews.ts';
import google, { watch } from '../grow/google.ts';

/** Threads gives no second key to renew a login with. The login itself is exchanged before its 60 days are over. */
async function threads() {
  for (const x of await tx(SYS, q => q.all(`select id from connections where kind = 'gr_threads' and coalesce((state->>'renewed')::timestamptz, created_at) < now() - interval '7 days'`))) await tx(SYS, async q => {
    const r = (await q.one('select * from connections where id = $1 for update', [x.id]))! as any, s = secretOf(r), a = await out(`${THREADS.replace('/v1.0', '')}/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(s.access)}`).catch(() => null); if (a?.json?.access_token) await q.all('update connections set secret_enc = $2, error = null, state = state || $3::jsonb where id = $1', [r.id, seal(JSON.stringify({ ...s, access: a.json.access_token, until: Date.now() + (Number(a.json.expires_in) || 59 * 86400) * 1000 - 60_000 }), 'connection:' + r.id), JSON.stringify({ renewed: new Date().toISOString() })]);
    else if (a?.json?.error) await q.all('update connections set error = $2 where id = $1', [r.id, 'Threads has ended this sign-in. Connect it again.']);
  }).catch(e => console.error('threads:', e.message));
}

const C = { contact_id: { to: 'contacts' } };
register({
  parts: { 'Marketing': ['grow_settings', 'social_media', 'social_posts', 'social_targets', 'social_comments', 'ad_campaigns', 'ad_days', 'prospects', 'site_checks', 'seo_keywords', 'seo_ranks', 'seo_answers', 'camp_links', 'partner_campaigns', 'partners', 'partner_media', 'partner_payouts', 'commissions', 'arrivals'], 'Reputation': ['review_requests', 'reviews', 'video_reviews', 'review_widgets', 'listings', 'competitors', 'competitor_days'] },
  // Counters, work that is computed again, and numbers that Google gives again.
  skip: ['go_clicks', 'grow_todo', 'gbp_days'],
  links: { social_targets: { post_id: { to: 'social_posts', need: true } }, social_comments: { target_id: { to: 'social_targets', need: true } }, ad_days: { campaign_id: { to: 'ad_campaigns' } }, prospects: C, site_checks: { prospect_id: { to: 'prospects', need: true } }, seo_ranks: { keyword_id: { to: 'seo_keywords', need: true } }, seo_answers: { keyword_id: { to: 'seo_keywords', need: true } },
    partners: { ...C, coupon_id: { to: 'coupons' }, campaign_id: { to: 'partner_campaigns' }, parent_id: { to: 'partners' } }, partner_media: { asset_id: { to: 'assets' } }, partner_payouts: { partner_id: { to: 'partners' } }, commissions: { ...C, partner_id: { to: 'partners' }, payment_id: { to: 'payments' }, payout_id: { to: 'partner_payouts' } }, arrivals: { contact_id: { to: 'contacts', need: true }, link_id: { to: 'camp_links' }, partner_id: { to: 'partners' } },
    review_requests: { contact_id: { to: 'contacts', need: true } }, reviews: { ...C, request_id: { to: 'review_requests' } }, video_reviews: { ...C, request_id: { to: 'review_requests' } }, competitor_days: { competitor_id: { to: 'competitors', need: true } } },
  // What was published must never be published again, and what was paid out stays paid out.
  keep: ['social_targets', 'partner_payouts', 'commissions'], named: ['social_media'], inside: ['media'],
  unique: { grow_settings: { review_slug: 'slug', partner_slug: 'slug' }, site_checks: { code: 'code' }, partners: { code: 'slug' }, camp_links: { code: 'slug' }, review_requests: { code: 'code' }, video_reviews: { key: 'code' }, review_widgets: { key: 'code' } },
  starts: ['review_got', 'video_got'], about: { review_got: 'review', video_got: 'video' }, fits: { review_got: (n, d) => (!n.site || n.site === d.site) && (!n.rate || (n.rate === 'low' ? bad(d) || d.stars === 3 : fine(d))) },
  steps: { review_ask: askStep },
  notices: { social: 'Social posts that need you or failed', review: 'New reviews', review_bad: 'Bad reviews', video: 'Videos from customers', partner: 'Partners and commissions' },
  rounds: { social: publish, sitechecks: checks, commissions: earnings, newreviews: fresh, reviewreplies: autos, reviewrequests: requests },
  hourly: { socialnumbers: numbers, ads: syncAll, seo: daily, reviews: pullAll, growwatch: watch, threads },
  paths: [[/^(social(?!-media)|gm|ads|seo|prospects|camp-links|partner|commissions)/, 'marketing'], [/^(reputation|review|video-|listing|gbp|competitor)/, 'reputation']],
  open: ['go', 'partner', 'r', 'w', 'vr', 'site-audit', 'gm'], frames: /^\/w\//, came,
  cards: {
    grow: async (q, _at, contact) => { const l = await q.all('select a.source, a.medium, a.campaign, a.at, p.name as partner from arrivals a left join partners p on p.id = a.partner_id where a.contact_id = $1 order by a.at desc limit 3', [contact]); return l.length ? { title: 'Where this person came from', icon: 'link', rows: l.map((x: any) => ({ text: x.partner || [x.source, x.medium].filter(Boolean).join(' / ') || '-', note: x.campaign || undefined })) } : null },
    reviews: async (q, _at, contact) => { const l = await q.all('select id, site, stars, good, text from reviews where contact_id = $1 order by at desc limit 3', [contact]), r = await q.all('select status, video from review_requests where contact_id = $1 order by created_at desc limit 2', [contact]); return l.length || r.length ? { title: 'Reviews', icon: 'star', rows: [...l.map((x: any) => ({ text: `${x.stars ? '★'.repeat(x.stars) : x.good === false ? '✕' : '✓'} ${x.site}`, note: x.text.slice(0, 120), go: 'reviews/' + x.id })), ...r.map((x: any) => ({ text: x.video ? 'Asked for a video' : 'Asked for a review', tr: true as const, state: x.status, go: x.video ? 'video-reviews' : 'review-requests' }))] } : null },
  },
  portal: [{ id: 'review', title: 'Your review', icon: 'star', show: async (q, at, _contact, o) => { if (!(await conf(q)).reviews.page) return null; const h = await homeOf(q, at), slug = await slugFor(q, at, 'review_slug', h.name); return `<p>${esc(t(o.lang, 'Your honest opinion helps us and other people.'))}</p><p><a class="b" href="${esc(o.base)}/r/${esc(slug)}">${esc(t(o.lang, 'Write your review'))}</a></p>` } }],
}, async app => { await app.register(social); await app.register(ads); await app.register(seo); await app.register(partners); await app.register(reviews); await app.register(google) });
