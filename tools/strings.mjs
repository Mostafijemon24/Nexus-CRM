// Lists every English text of the product that has no translation in one language: node tools/strings.mjs web/js/lang/bn.js
// It reads quoted text and text between tags in web/js, and the messages the server sends.
import { readFileSync, readdirSync } from 'node:fs';
const root = new URL('../', import.meta.url), read = f => readFileSync(new URL(f, root), 'utf8');
/** Of the templates only the names: what stands in them is a draft that the business changes, in its own language. */
const names = t => t.split('\n').map(l => /^const (DIC|DSET)=/.test(l) ? l : (l.match(/^'[^']*'(?=:\(\))|(TP|TE)\('[^']*','[^']*'|FT2\('[^']*'/) || [''])[0]).join('\n');
export function strings() {
  const out = new Set(), add = s => { s = s.replace(/\\u2019/g, '’').replace(/\\'/g, "'").trim(); if (/^[A-Z0-9(]/.test(s) && /[a-z]{2}/.test(s) && !/[{}<>=;$_]|\\|^[A-Z][a-z]+[A-Z]|^(GET|POST|Tab|Esc|Enter|Escape|UTC|Bearer|Opera|Edge?|Mac OS X)$|fromEntries|^No action|^\d-digit$|^Basic$|^Not there$|^\(Twilio code$|^Nexus (test|backups)$|^String\(|prefers-color| like \?|^PRODID|^DOMContent|^#px|^#vh$|^Noto Sans|^(Hind Siliguri|Hanken Grotesk|Times New Roman|Trebuchet MS|X-Nexus-.*|Ctrl [A-Z]|Alder Lane|Lin|Grace|Grace Lin|Lin Studio|Facebook|Instagram|Google|Auto-Submitted|Alt .*|# # # auto|# auto|# auto # #|Authorization: …)$/.test(s)) out.add(s.replace(/\d[\d.,:]*\d|\d/g, '#')) };
  for (const f of readdirSync(new URL('web/js/', root)).filter(f => f.endsWith('.js') && !/icons|i18n/.test(f))) { const t = f === 'templates.js' ? names(read('web/js/' + f)) : read('web/js/' + f).replace(/^\s*\/\/.*$/gm, '').replace(/\bM\('[^']*'/g, ''); for (const m of t.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) add(m[1]); for (const m of t.matchAll(/>([^<>`{}$]+)(?=[<$])/g)) add(m[1]); for (const m of t.matchAll(/="([A-Z][^"<>$]*)"/g)) add(m[1]); for (const m of t.matchAll(/`([A-Z][^`$<]*)`/g)) add(m[1]) }
  for (const f of [...readdirSync(new URL('server/routes/', root)).map(x => 'routes/' + x), 'http.ts', 'app.ts', 'backup/engine.ts', 'backup/places.ts', 'backup/file.ts', 'worker.ts', 'talk.ts', 'twilio.ts', 'mailbox.ts']) { const t = read('server/' + f).replace(/^\s*\/\/.*$/gm, ''); for (const m of t.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) if (/\s|^(Active|Suspended|Waiting|Running|Completed|Failed|Daily|Import)$/.test(m[1])) add(m[1]) }
  // What automations write in their log, why something was left out, and the small words on public pages and forms.
  for (const f of ['flows.ts', 'campaigns.ts', 'rules.ts', 'fill.ts', 'pages.ts']) { const t = read('server/' + f).replace(/^\s*\/\/.*$/gm, ''); for (const m of t.matchAll(/'([A-Z][^'\\\n]*)'/g)) if (!/^(Auto-Submitted|Nexus-CRM|List-)/.test(m[1])) add(m[1]) }
  // Most texts of the AI files are instructions to the AI and stay English. These begin the ones that people read.
  for (const f of readdirSync(new URL('server/ai/', root))) for (const m of read('server/ai/' + f).replace(/^\s*\/\/.*$/gm, '').matchAll(/'([A-Z][^'\\\n]*)'/g)) if (/^(AI (agent$|agents|answer)|Ask AI|A (caller|customer) waits|An answering|Anthropic does|Automation|Better texts|Call (summary|with the)|Could not answer|Email (with|agent)|Form with|Page with|Phone agent|Goal reached|Handed over|Put through to|Suggested answer|Summary of|Testing|This agent is gone|When the limit|Moved$|Understands best|For companies whose|Good answers at|Fast and very cheap|Text messages$|Website (chat|visitor)|No (AI key|text was)|Save this|The (AI|agency|answer became|call was|customer wants|most messages)|There is no (money|text)|This (account has|address leads|kind of|file could|person does not want calls)|Your agreement|Add tags|Remove tags|New (contact|deal)$)/.test(m[1])) add(m[1]);
  // Invoices, documents, plans and wallets: pages that customers see, emails, and why something did not work.
  for (const f of readdirSync(new URL('server/pay/', root))) for (const m of read('server/pay/' + f).replace(/^\s*\/\/.*$/gm, '').matchAll(/'([#A-Z][^'\\\n]*)'/g)) if (!/^(Idempotency|Stripe-|PayPal-|Content-|MessageSid|[A-Z]{3}$)/.test(m[1])) add(m[1].replace(/^# /, '# '));
  for (const w of ['Round # of #', 'Task for', 'The other side answered with #', '# of # stars', 'days', 'hours', 'min', 'sec']) out.add(w);
  // Emails about bookings and the first pipeline are written in the language of the calendar or the person.
  for (const m of (read('server/calendar.ts') + read('server/routes/deals.ts')).matchAll(/'([A-Z][^'\\\n]*)'/g)) add(m[1]);
  // Problems with a mail server name the one of the two that made them.
  for (const m of read('server/mailbox.ts').matchAll(/`(The \$\{what\}[^`$]*)`/g)) for (const w of ['server for sending', 'server for receiving']) add(m[1].replace('${what}', w));
  // Pieces that only look like texts: the rest of the sentence stands in the code, or it is a list of values.
  for (const w of ['# month - # day', 'Amount (', 'Error', 'It shows your plans. After the payment,', 'Physical Digital Service', 'Promise.all(', 'What was read (']) out.delete(w);
  return [...out].sort();
}
export const load = f => { const w = {}; new Function('I18N', readFileSync(f, 'utf8'))(w); return Object.values(w)[0] };
if (process.argv[2]) { const d = load(process.argv[2]); for (const s of strings()) if (!(s in d)) console.log(s) }
