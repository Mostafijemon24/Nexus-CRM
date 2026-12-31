// Calls and AI: power dialer, call menus, scripts, managed agents, agent studio, tests, content, MCP.
import { register } from '../registry.ts';
import { randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import { contentRoutes } from '../talk/content.ts';
import { dialRoutes } from '../talk/dialer.ts';
import { lineRoutes } from '../talk/lines.ts';
import { mcpRoutes } from '../talk/mcp.ts';
import { menuRoutes } from '../talk/menus.ts';
import { readCalls, reportRoutes } from '../talk/reports.ts';
import { runTests, testRoutes } from '../talk/tests.ts';
import { begin, lookForWork, workRoutes, workRuns } from '../talk/work.ts';

/** The worker starts rounds every 20 seconds. Somebody waits on the screen for these, so they look again until the next round. */
let up = true;
const steady = (f: () => Promise<unknown>) => async () => { if (!process.listeners('SIGTERM').includes(down)) process.on('SIGTERM', down).on('SIGINT', down); for (const end = Date.now() + 18_000; up && Date.now() < end; ) { await f(); if (config.test) return; await new Promise(r => setTimeout(r, 1500)) } };
const down = () => { up = false };

register({
  parts: { 'Conversations': ['call_scripts', 'call_answers', 'call_lists', 'call_items', 'dial_calls', 'call_menus', 'menu_visits', 'call_reports'], 'AI': ['talk_settings', 'work_agents', 'work_versions', 'work_runs', 'work_steps', 'agent_tests', 'test_runs', 'made_texts'] },
  // Keys are logins and have to be made again. Rounds last seconds, the count of a month is only for limits, and voices are made again when a menu is published.
  skip: ['mcp_keys', 'dial_rounds', 'provider_use', 'menu_sounds'],
  links: {
    call_answers: { contact_id: { to: 'contacts', need: true }, script_id: { to: 'call_scripts' }, message_id: { to: 'messages' } }, call_lists: { script_id: { to: 'call_scripts' } }, call_items: { list_id: { to: 'call_lists', need: true }, contact_id: { to: 'contacts', need: true }, message_id: { to: 'messages' } }, dial_calls: { list_id: { to: 'call_lists', need: true }, contact_id: { to: 'contacts', need: true }, message_id: { to: 'messages' } },
    menu_visits: { menu_id: { to: 'call_menus', need: true }, message_id: { to: 'messages', need: true } }, call_reports: { message_id: { to: 'messages', need: true }, contact_id: { to: 'contacts', need: true } }, work_versions: { agent_id: { to: 'work_agents', need: true } }, work_runs: { agent_id: { to: 'work_agents', need: true }, contact_id: { to: 'contacts' } }, work_steps: { run_id: { to: 'work_runs', need: true } },
    agent_tests: { ai_agent_id: { to: 'ai_agents' }, work_agent_id: { to: 'work_agents' } }, test_runs: { test_id: { to: 'agent_tests', need: true } }, made_texts: { asset_id: { to: 'assets' } },
  }, ids: ['round'],
  paths: [[/^(call-|menu)/, 'phone'], [/^(work-|agent-tests|content|mcp)/, 'ai']], starts: ['call_outcome', 'call_report'],
  fits: { call_outcome: (n, d) => (!n.outcome || n.outcome === d.outcome) && (!n.list || n.list === d.list), call_report: (n, d) => (!n.mood || n.mood === d.mood) && (!n.below || d.score !== null && d.score < Number(n.below)) },
  steps: { async agent({ q, at, r, n, v }: any) { const a = await q.one('select * from work_agents where id::text = $1 and is_on', [String(n.agent || '')]); if (!a) return { log: { status: 'Skipped', text: 'This agent is off' } }; const x = await v(), i = await begin(q, at, a, { key: `f:${r.id}:${n.id}:${randomUUID().slice(0, 8)}`, contact: r.contact_id, test: r.test, data: { text: x.message || '' } }); return { log: { status: i ? 'Done' : 'Skipped', text: i ? `Started ${a.name}` : 'The limit of runs for one day is reached' } } } },
  wrong: { agent: n => n.agent ? null : 'Choose an agent' },
  notices: { agent_asks: 'An AI agent waits for approval', agent_failed: 'An AI agent could not finish' },
  rounds: { 'agent-starts': lookForWork, 'agent-work': steady(async () => { for (let i = 0; i < 5 && await workRuns(); i++); }), 'agent-tests': steady(runTests), 'call-reports': readCalls },
  cards: { async talk(q, _at, contact) {
    const a = await q.all(`select c.answers, c.at, s.name from call_answers c left join call_scripts s on s.id = c.script_id where c.contact_id = $1 order by c.at desc limit 2`, [contact]), r = await q.all(`select result->>'summary' as summary, mood, score::float8 as score from call_reports where contact_id = $1 and status = 'Done' order by at desc limit 2`, [contact]);
    return a.length || r.length ? { title: 'Calls', icon: 'phone', go: 'voice-intel', rows: [...r.map((x: any) => ({ text: x.summary, state: x.mood })), ...a.flatMap((x: any) => x.answers.slice(0, 8).map((y: any) => ({ text: `${y.q}${/[?:]$/.test(y.q) ? "" : ":"} ${y.a}`, note: x.name || undefined })))] } : null;
  } },
}, async app => { for (const f of [dialRoutes, lineRoutes, menuRoutes, reportRoutes, workRoutes, testRoutes, contentRoutes, mcpRoutes]) await f(app) });
