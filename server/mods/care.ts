// Customer care: help desk, help center, satisfaction, customer health, projects, field service, timesheets.
import { merge } from '../fill.ts';
import { account, isId } from '../http.ts';
import { tx } from '../db.ts';
import { register } from '../registry.ts';
import { csatRoutes, askSurvey, sendRound } from '../care/csat.ts';
import { fieldRoutes, jobCard, jobPortal, newJob } from '../care/field.ts';
import { healthCard, healthHour, healthRoutes } from '../care/health.ts';
import { helpRoutes } from '../care/help.ts';
import { newProject, projectCard, projectPortal, projectRoutes } from '../care/projects.ts';
import { lateRound, mailRound, openTicket, setStatus, ticketCard, ticketPortal, ticketRoutes } from '../care/tickets.ts';
import { forgotten, timeRoutes } from '../care/time.ts';

const ok = (text: string, data?: object) => ({ log: { status: 'Done', text }, data }), skip = (text: string) => ({ log: { status: 'Skipped', text } }), is = (a: any, b: any) => !a || a === b;
const K = { contact_id: { to: 'contacts' } } as const, MUST = { contact_id: { to: 'contacts', need: true } } as const;
const who = async (q: any, r: any, v: unknown) => v === 'owner' || !v ? (await q.one('select owner_id from contacts where id = $1', [r.contact_id]))?.owner_id || null : isId(v) ? (await q.one('select user_id from memberships where user_id = $1', [v]))?.user_id || null : null;

register({
  parts: {
    'Help desk': ['care_settings', 'tickets', 'ticket_posts', 'ticket_files', 'ticket_links', 'ticket_macros', 'ticket_views'], 'Help center': ['help_centers', 'help_topics', 'help_articles', 'help_versions', 'help_searches'], 'Satisfaction and health': ['surveys', 'survey_answers', 'health_scores', 'health_days'],
    'Projects': ['projects', 'project_stages', 'milestones', 'project_tasks', 'project_notes', 'project_files'], 'Field service and time': ['field_areas', 'field_jobs', 'field_parts', 'field_files', 'time_people', 'time_entries', 'time_weeks'],
  },
  skip: ['care_mail'], // a waiting list that is empty again after some seconds
  unique: { help_centers: { slug: 'slug' } },
  links: {
    tickets: { ...K, merged_into: { to: 'tickets' } }, ticket_posts: { ticket_id: { to: 'tickets', need: true }, message_id: { to: 'messages' } }, ticket_files: { post_id: { to: 'ticket_posts', need: true } }, ticket_links: { ticket_id: { to: 'tickets', need: true }, other_id: { to: 'tickets', need: true } },
    help_centers: { source_id: { to: 'ai_sources' } }, help_articles: { topic_id: { to: 'help_topics' }, first_id: { to: 'help_articles' } }, help_versions: { article_id: { to: 'help_articles', need: true } }, survey_answers: { survey_id: { to: 'surveys', need: true }, ...MUST, task_id: { to: 'tasks' } }, health_scores: MUST, health_days: MUST,
    projects: { ...K, deal_id: { to: 'deals' } }, project_stages: { project_id: { to: 'projects', need: true } }, milestones: { project_id: { to: 'projects', need: true } }, project_tasks: { task_id: { to: 'tasks', need: true }, project_id: { to: 'projects', need: true }, stage_id: { to: 'project_stages' }, milestone_id: { to: 'milestones' } }, project_notes: { project_id: { to: 'projects', need: true }, task_id: { to: 'tasks' } }, project_files: { project_id: { to: 'projects', need: true } },
    field_jobs: { ...K, area_id: { to: 'field_areas' }, project_id: { to: 'projects' }, estimate_id: { to: 'invoices' }, invoice_id: { to: 'invoices' } }, field_parts: { job_id: { to: 'field_jobs', need: true }, product_id: { to: 'products' } }, field_files: { job_id: { to: 'field_jobs', need: true } }, time_entries: { ...K, project_id: { to: 'projects' }, task_id: { to: 'tasks' }, job_id: { to: 'field_jobs' }, invoice_id: { to: 'invoices' } },
  },
  named: ['surveys', 'projects'],
  starts: ['ticket_new', 'ticket_status', 'rated', 'health', 'project_status', 'job_status'], about: { ticket_new: 'ticket', ticket_status: 'ticket', rated: 'answer', project_status: 'project', job_status: 'job' },
  fits: { ticket_new: (n, d) => is(n.priority, d.priority) && is(n.source, d.source), ticket_status: (n, d) => is(n.status, d.status), rated: (n, d) => is(n.survey, d.survey) && (n.how === 'low' ? !!d.low : n.how === 'good' ? !d.low : true), health: (n, d) => is(n.status, d.status), project_status: (n, d) => is(n.status, d.status), job_status: (n, d) => is(n.status, d.status) },
  steps: {
    async ticket_add({ q, at, r, n, v }) { const x = await v(), t = await openTicket(q, at, { contact: r.contact_id, subject: merge(n.subject, x).trim() || 'New ticket', body: merge(n.text || '', x), priority: n.priority, assignee: await who(q, r, n.who), source: 'Automation' }); return ok('Opened ticket #' + t.number, { ticket: t.id }) },
    async ticket_set({ q, at, r, n }) { const x = isId(r.data.ticket) ? await q.one('select * from tickets where id = $1 for update', [r.data.ticket]) : null; if (!x) return skip('There is no ticket here'); if (n.status) await setStatus(q, at, x, n.status); if (n.who) await q.all('update tickets set assignee_id = $2 where id = $1', [x.id, await who(q, r, n.who)]); return ok('Changed ticket #' + x.number) },
    async survey_send({ q, at, r, n }) { if (!isId(n.survey)) return skip('No survey is chosen'); const why = await askSurvey(q, at, n.survey, r.contact_id, null); return why ? skip(why) : ok('Sent a survey') },
    async project_new({ q, at, r, n, v }) { const x = await v(), t = isId(n.template) ? await q.one('select id, name from projects where id = $1 and template', [n.template]) : null; if (n.template && !t) return skip('This template was deleted'); const d = isId(r.data.deal) ? await q.one('select id, name from deals where id = $1', [r.data.deal]) : null; if (d && await q.one('select 1 from projects where deal_id = $1', [d.id])) return skip('This deal already has a project'); const name = merge(n.name || '', x).trim() || d?.name || `${t?.name || 'Project'}: ${x.name || ''}`.trim(), i = await newProject(q, at, { name, template: t?.id, contact: r.contact_id, deal: d?.id, owner: await who(q, r, n.who) }); return ok('Started the project ' + name, { project: i }) },
    async job_new({ q, at, r, n, v }) { const x = await v(), a = isId(r.data.appointment) ? await q.one('select starts_at, ends_at from appointments where id = $1', [r.data.appointment]) : null, j = await newJob(q, at, { title: merge(n.title || '', x).trim() || 'New request', contact: r.contact_id, address: merge(n.address || '', x).trim() || null, note: merge(n.text || '', x).trim() || null, assignee: n.who ? await who(q, r, n.who) : null, starts: n.when === 'visit' && a ? a.starts_at : null, ends: n.when === 'visit' && a ? a.ends_at : null }); return ok('Added job ' + j.number, { job: j.id }) },
  },
  wrong: { ticket_add: n => n.subject?.trim() ? null : 'Write what the ticket is about', survey_send: n => n.survey ? null : 'Choose a survey', job_new: n => n.title?.trim() ? null : 'Write what has to be done', ticket_set: n => n.status || n.who ? null : 'Choose what changes' },
  rounds: { 'ticket mail': mailRound, 'late tickets': lateRound, surveys: sendRound }, hourly: { health: healthHour, clocks: forgotten },
  paths: [[/^care(\/|$)/, 'care']], open: ['help', 'ticket', 'rate', 'project'],
  notices: { 'ticket.new': 'New tickets and tickets given to you', 'ticket.reply': 'Answers of customers in tickets', 'ticket.late': 'Tickets that are overdue', 'care.mention': 'Somebody mentions you', 'rating.low': 'Unhappy answers in surveys', 'health.risk': 'Customers who may leave', 'project.task': 'New tasks in projects', 'project.note': 'Messages of customers in projects', 'job.new': 'New jobs and requests', 'job.done': 'Finished jobs', 'time.week': 'Decisions about your timesheet', 'time.clock': 'A clock that you forgot' },
  cards: { tickets: ticketCard, care_health: healthCard, projects: projectCard, jobs: jobCard },
  portal: [{ id: 'tickets', title: 'Your requests', icon: 'life-buoy', show: ticketPortal }, { id: 'projects', title: 'Your projects', icon: 'kanban', show: projectPortal }, { id: 'jobs', title: 'Your jobs', icon: 'hard-hat', show: jobPortal }],
}, async app => {
  await ticketRoutes(app); await helpRoutes(app); await csatRoutes(app); await healthRoutes(app); await projectRoutes(app); await fieldRoutes(app); await timeRoutes(app);
  /** What the editor of automations can choose from. */
  app.get('/api/accounts/:acc/care/choices', async r => { const c = await account(r); return await tx(c.scope, async q => ({ surveys: await q.all('select id, name from surveys order by lower(name)'), templates: await q.all('select id, name from projects where template order by lower(name)') })) });
});
