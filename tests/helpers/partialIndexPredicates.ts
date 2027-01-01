const stripComments = (sql: string): string =>
  sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((l) => l.replace(/--.*$/, ''))
    .join('\n');

export function undeclaredNotNullPredicates(sql: string): string[] {
  const declared = new Set(
    [...sql.matchAll(/^\s*--\s*@nullable:\s*([a-z_][a-z0-9_.]*)\s*$/gim)].map((m) =>
      m[1].toLowerCase()
    )
  );
  const out: string[] = [];
  const re =
    /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][a-z0-9_]*)\s+ON\s+(?:ONLY\s+)?(?:(?:public|smarter_private|operational_source_intake)\.)?([a-z_][a-z0-9_]*)[^;]*?\bWHERE\b([^;]*);/gi;
  for (const m of stripComments(sql).matchAll(re)) {
    const [, idx, table, pred] = m;
    for (const c of pred.matchAll(/\b([a-z_][a-z0-9_]*)\s+IS\s+NOT\s+NULL\b/gi)) {
      const col = c[1].toLowerCase();
      if (!declared.has(`${table.toLowerCase()}.${col}`)) out.push(`${idx}: ${table}.${col}`);
    }
  }
  return out;
}
