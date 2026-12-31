// Memberships: courses, communities, certificates, points, the marketplace, and the customer's own page with its login.
import { tx } from '../db.ts';
import { homeOf } from '../fill.ts';
import { tell } from '../pay/money.ts';
import { register } from '../registry.ts';
import { t } from '../words.ts';
import certs, { issue } from '../members/certs.ts';
import { portalLink, scopeOf, sweep } from '../members/core.ts';
import courses from '../members/courses.ts';
import { clear } from '../members/files.ts';
import groups, { digests, mailPosts } from '../members/groups.ts';
import loyalty, { birthdays, book } from '../members/loyalty.ts';
import market, { freshen } from '../members/market.ts';
import portal from '../members/portal.ts';
import team, { grant, target } from '../members/team.ts';

/** Tells people what was opened for them, unless they opened it themselves. */
async function opened() {
  for (const x of await tx({ scope: 'system' }, q => q.all(`select id, agency_id, account_id from member_access where told_at is null and created_at < now() - interval '3 seconds' order by created_at limit 100`))) { const at = { agency: x.agency_id, account: x.account_id }; await tx(scopeOf(at), async q => {
    const a = await q.one('update member_access set told_at = now() where id = $1 and told_at is null returning *', [x.id]); if (!a || a.status !== 'Active') return; const o = await q.one(`select ${a.course_id ? 'c.name from courses' : 'c.name from communities'} c where id = $1 and deleted_at is null and is_on`, [a.course_id || a.community_id]), k = await q.one('select name from contacts where id = $1', [a.contact_id]); if (!o || !k) return; const h = await homeOf(q, at), w = (s: string) => t(h.lang, s);
    await tell(q, at, a.contact_id, 'Email', { key: `open:${a.id}:${new Date(a.started_at).getTime()}`, subject: `${w('This is open for you now')}: ${o.name}`, text: [`${w('Hello')} ${String(k.name).split(/\s+/)[0]},`, '', w('You can start at once. Log in with this email address and we send you a code.'), '', await portalLink(q, at, h, a.course_id ? '/courses/' + a.course_id : '/community/' + a.community_id), '', h.name].join('\n') });
  }).catch(e => console.error('access mail:', e.message)) }
}
const need = true as const, to = (s: string) => ({ to: s }), must = (s: string) => ({ to: s, need });
register({
  // Course files: the copy holds the list; the videos themselves lie on the disk of the server and stay there for 60 days after they were deleted.
  parts: { 'Memberships': ['cert_designs', 'courses', 'course_parts', 'course_files', 'lessons', 'lesson_progress', 'lesson_comments', 'communities', 'community_channels', 'community_posts', 'community_comments', 'community_marks', 'members', 'member_access', 'certificates', 'member_settings'], 'Points and rewards': ['loyalty_cards', 'loyalty_moves', 'loyalty_rewards', 'loyalty_codes'], 'Marketplace': ['market_listings'] },
  // Logins of customers never go into a file that somebody can download: after a restore they ask for a new code.
  skip: ['member_passwords', 'member_sessions', 'member_codes'],
  links: {
    courses: { product_id: to('products'), cert_id: to('cert_designs') }, course_parts: { course_id: must('courses') }, course_files: { contact_id: must('contacts') }, lessons: { course_id: must('courses'), part_id: must('course_parts'), file_id: to('course_files') }, lesson_progress: { course_id: must('courses'), lesson_id: must('lessons'), contact_id: must('contacts'), file_id: to('course_files') }, lesson_comments: { course_id: must('courses'), lesson_id: must('lessons'), contact_id: must('contacts') },
    communities: { product_id: to('products') }, community_channels: { community_id: must('communities') }, community_posts: { community_id: must('communities'), channel_id: must('community_channels'), contact_id: to('contacts') }, community_comments: { post_id: must('community_posts'), contact_id: to('contacts') }, community_marks: { post_id: must('community_posts'), comment_id: must('community_comments'), contact_id: must('contacts') },
    members: { contact_id: must('contacts') }, member_access: { contact_id: must('contacts'), course_id: must('courses'), community_id: must('communities'), order_id: to('orders'), subscription_id: to('subscriptions') }, certificates: { cert_id: to('cert_designs'), course_id: to('courses'), contact_id: to('contacts') },
    loyalty_cards: { contact_id: must('contacts'), from_id: to('contacts') }, loyalty_moves: { contact_id: to('contacts') }, loyalty_rewards: { course_id: to('courses') }, loyalty_codes: { contact_id: to('contacts'), reward_id: to('loyalty_rewards'), coupon_id: to('coupons') }, market_listings: { course_id: must('courses'), community_id: must('communities') } },
  unique: { member_settings: { slug: 'slug' }, courses: { slug: 'slug' }, communities: { slug: 'slug' }, certificates: { number: 'code' }, loyalty_cards: { code: 'code' } },
  named: ['courses', 'communities', 'cert_designs'], ids: ['place'], keep: ['loyalty_moves'],
  open: ['portal', 'learn', 'group', 'cert', 'invite', 'market'],
  paths: [[/^(courses|course-|lessons|lesson-|communities|cert|members|portal|market)/, 'members'], [/^loyalty/, 'marketing']],
  starts: ['course_open', 'course_done', 'group_joined', 'loyalty_tier'], about: { course_open: 'course', course_done: 'course', group_joined: 'group' },
  fits: { course_open: (n, d) => !n.course || n.course === d.course, course_done: (n, d) => !n.course || n.course === d.course, group_joined: (n, d) => !n.group || n.group === d.group, loyalty_tier: (n, d) => !n.tier || n.tier === d.tier },
  steps: {
    async access_give({ q, at, r, n }) { const by = await target(q, n.access).catch(() => null); if (!by) return { log: { status: 'Skipped', text: 'This course or community is not here any more' } }; const fresh = await grant(q, at, r.contact_id, by, 'Automation', { ends: Number(n.days) > 0 ? new Date(Date.now() + Number(n.days) * 86400_000).toISOString() : null }); return { log: { status: 'Done', text: fresh ? 'Access was given' : 'They had access already' } } },
    async access_take({ q, r, n }) { const by = await target(q, n.access).catch(() => null), x = by ? await q.all(`update member_access set status = 'Ended' where contact_id = $1 and ${by.course ? 'course_id' : 'community_id'} = $2 and status = 'Active' returning id`, [r.contact_id, by.course || (by as any).group]) : []; return { log: { status: x.length ? 'Done' : 'Skipped', text: x.length ? 'Access was taken away' : 'They had no access' } } },
    async points_give({ q, at, r, n }) { const p = Math.floor(Number(n.points)); if (!(p > 0)) return { log: { status: 'Skipped', text: 'No points were chosen' } }; const x = await book(q, at, r.contact_id, p, 'Automation', String(n.text || '').slice(0, 200), `flow:${r.id}:${n.id}:${r.n}`); return { log: { status: x === null ? 'Skipped' : 'Done', text: 'Points were given' } } },
    async cert_give({ q, at, r, n }) { const x = n.cert ? await issue(q, at, n.cert, r.contact_id, {}) : null; return { log: { status: x ? 'Done' : 'Skipped', text: x ? 'A certificate was issued' : 'This certificate is not here any more' } } } },
  wrong: { access_give: n => n.access ? null : 'Choose a course or a community', access_take: n => n.access ? null : 'Choose a course or a community', points_give: n => Number(n.points) > 0 ? null : 'Enter how many points', cert_give: n => n.cert ? null : 'Choose a certificate' },
  rounds: { access: opened, posts: mailPosts }, hourly: { birthdays, digests, market: freshen, members: sweep, files: () => clear() },
  notices: { member_gone: 'A customer deleted their account', member_request: 'Somebody wants to join a community', member_report: 'A member reported a post', member_file: 'A customer sent a file', course_done: 'A course was finished', course_task: 'Somebody sent the answer to a task', course_comment: 'New comment in a course', reward_taken: 'Somebody took a reward', market_check: 'News about an offer on the marketplace' },
  cards: { members: async (q, _at, contact) => {
    const m = await q.one('select id, status, last_at from members where contact_id = $1', [contact]), l = await q.all(`select a.course_id, a.community_id, coalesce(c.name, g.name) as name, a.status, a.done_at from member_access a left join courses c on c.id = a.course_id left join communities g on g.id = a.community_id where a.contact_id = $1 and coalesce(c.deleted_at, g.deleted_at) is null order by a.created_at desc limit 8`, [contact]), p = await q.one('select balance, tier from loyalty_cards where contact_id = $1', [contact]), f = await q.all(`select name from course_files where contact_id = $1 and folder = 'Member' order by created_at desc limit 3`, [contact]); if (!m && !l.length && !p) return null;
    return { title: 'Memberships', icon: 'graduation-cap', go: m ? 'member-list/' + m.id : 'member-list', rows: [...(m ? [{ text: 'Customer page', tr: true as const, note: m.last_at ? new Date(m.last_at).toISOString().slice(0, 10) : undefined, state: m.status }] : []), ...l.map((x: any) => ({ text: x.name, state: x.done_at ? 'Done' : x.status, go: x.course_id ? 'course-edit/' + x.course_id : 'community/' + x.community_id })), ...(p ? [{ text: 'Points', tr: true as const, note: `${p.balance}${p.tier ? ', ' + p.tier : ''}`, go: 'loyalty' }] : []), ...f.map((x: any) => ({ text: x.name, go: m ? 'member-list/' + m.id : undefined }))] } } },
}, async app => { for (const f of [courses, groups, certs, loyalty, market, team, portal]) await app.register(f) });
