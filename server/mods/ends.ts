// Small ends of many areas that have tables of their own: expenses.
import type { Q } from '../db.ts';
import { homeOf } from '../fill.ts';
import { day, show } from '../pay/money.ts';
import { register } from '../registry.ts';
import { expenseRoutes } from '../ends/expenses.ts';

register({
  parts: { Expenses: ['expenses', 'expense_files'] },
  links: { expenses: { contact_id: { to: 'contacts' }, project_id: { to: 'projects' } }, expense_files: { expense_id: { to: 'expenses', need: true } } },
  paths: [[/^expense(s|-profit)(\W|$)/, 'money']],
  cards: { expenses: async (q: Q, at, c) => {
    const l = await q.all(`select day::text as day, supplier, category, amount, currency from expenses where contact_id = $1 and deleted_at is null order by day desc, created_at desc limit 5`, [c]); if (!l.length) return null; const h = await homeOf(q, at);
    return { title: 'Expenses', icon: 'wallet', go: 'expenses', rows: l.map(x => ({ text: x.supplier, note: `${show(x.amount, x.currency, h.lang)} · ${day(x.day, h.lang)}` })) };
  } },
}, async app => { await app.register(expenseRoutes) });
