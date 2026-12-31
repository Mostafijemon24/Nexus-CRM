/** Reads CSV with quotes, commas or semicolons, and line breaks inside cells. */
export function parseCsv(s: string): string[][] {
  s = s.replace(/^\uFEFF/, ''); const first = s.slice(0, (s.indexOf('\n') + 1 || s.length + 1) - 1), sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0]!;
  const out: string[][] = []; let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++ } else q = false } else cell += c }
    else if (c === '"' && !cell) q = true;
    else if (c === sep) { row.push(cell); cell = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim())) out.push(row); row = [] }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim())) out.push(row);
  return out;
}
// A cell that starts like a formula would run in Excel, so it gets a leading apostrophe. Phone numbers such as +1 555 stay as they are.
export const csvCell = (v: unknown) => { let s = Array.isArray(v) ? v.join(', ') : String(v ?? ''); if (/^[=@\t\r]/.test(s) || (/^[+-]/.test(s) && !/^[+-][\d\s().-]*$/.test(s))) s = "'" + s; return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s };
