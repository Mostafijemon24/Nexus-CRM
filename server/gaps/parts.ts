// Installments of an invoice.
export type Part = { amount: number; due_on: string };
/** What should be paid next: the rest of the first open installment, or more when several days have passed. */
export function nextPart(i: { total: number; paid: number; parts?: Part[] | null }) {
  if (!i.parts?.length || i.total <= i.paid) return null; const today = new Date().toISOString().slice(0, 10); let sum = 0, over = 0, first: Part | null = null, rest = 0; for (const p of i.parts) { sum += Number(p.amount); if (p.due_on <= today) over = sum; if (!first && sum > i.paid) { first = p; rest = sum - i.paid } } return first && { due_on: first.due_on, amount: Math.max(rest, over - i.paid) };
}
