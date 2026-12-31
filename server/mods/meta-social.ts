// Facebook and Instagram: pages, comments, forms in ads.
import { register } from '../registry.ts';
import { tx } from '../db.ts';
import comments, { acts, firstLook, pullAll } from '../meta-social/comments.ts';
import desk, { healthAll } from '../meta-social/desk.ts';
import leads, { pollLeads, syncForms } from '../meta-social/leads.ts';

register({
  parts: { Conversations: ['net_posts', 'comment_rules', 'comment_hits'] },
  // What still has to be done at Meta. In another account, or done again after a restore, it would answer people twice. The login itself (channels) is never part of a backup, so a restored account is connected to no page.
  skip: ['comment_acts'],
  links: { post_comments: { dm_id: { to: 'messages' } }, comment_hits: { rule_id: { to: 'comment_rules', need: true }, comment_id: { to: 'post_comments' } }, lead_forms: { stage_id: { to: 'stages' } }, leads: { deal_id: { to: 'deals' } } },
  notices: { net_comment: 'Comments on Facebook and Instagram', ad_lead: 'Leads from forms in ads', net_login: 'The Facebook login ends or stopped working' },
  paths: [[/^(comments|comment-rules|net|net-pic)(\/|$)/, 'inbox'], [/^lead-forms(\/|$)/, 'marketing']],
  rounds: { netacts: () => acts(), netcomments: pullAll, netleads: () => pollLeads() },
  hourly: { netlogin: healthAll, netacts: async () => { await tx({ scope: 'system' }, q => q.all(`delete from comment_acts where status in ('Done', 'Failed') and at < now() - interval '30 days'`)) } },
  cards: {
    net: async (q, _at, contact) => {
      const who = await q.all(`select channel, name, username from net_people where contact_id = $1 and channel in ('Facebook', 'Instagram') order by channel limit 6`, [contact]), said = await q.all('select id, channel, text, at, gone from post_comments where contact_id = $1 and not is_out order by at desc limit 5', [contact]), l = await q.all('select l.answers, l.ad, l.campaign, f.name from leads l left join lead_forms f on f.id = l.form_id where l.contact_id = $1 order by l.at desc limit 3', [contact]);
      if (!who.length && !said.length && !l.length) return null; const cut = (s: string, n: number) => s.length > n ? s.slice(0, n - 1).trim() + '…' : s;
      return { title: 'Facebook and Instagram', icon: 'facebook', rows: [...who.map((x: any) => ({ text: x.username ? '@' + String(x.username).replace(/^@/, '') : x.name || x.channel, note: x.channel })), ...said.map((x: any) => x.gone ? { text: 'Deleted comment', note: x.channel, go: 'comments/' + x.id, tr: true as const } : { text: cut(x.text || '-', 140), note: x.channel, go: 'comments/' + x.id }), ...l.map((x: any) => ({ text: [x.name, x.campaign].filter(Boolean).join(', ') || '-', note: cut((x.answers as { q: string; a: string }[]).map(a => `${a.q}: ${a.a}`).join(' · '), 400) || undefined }))] };
    },
  },
}, async app => {
  await desk(app, async (at, page) => { await syncForms(at, page); await firstLook(at, page) }); await comments(app); await leads(app);
});
