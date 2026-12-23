/**
 * Shared pure SQL static-analysis helpers used across Database CPU Hygiene
 * law tests (Waves 1-6). Kept in tests/helpers/ so law test files never
 * import another *.law.test.ts file's top-level describe() blocks.
 */

export function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

export function extractSqlFunctionParts(
  cleanedSql: string,
  qualifiedOrBareFnPattern: string
): Array<{ header: string; body: string }> {
  const fnRe = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${qualifiedOrBareFnPattern}\\s*\\(([\\s\\S]*?)AS\\s+(\\$(?:[A-Za-z_][A-Za-z0-9_]*)?\\$)([\\s\\S]*?)\\2`,
    'gi'
  );
  const out: Array<{ header: string; body: string }> = [];
  for (const m of cleanedSql.matchAll(fnRe)) {
    out.push({ header: m[1], body: m[3] });
  }
  return out;
}

function splitTopLevelTableItems(defs: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < defs.length; i += 1) {
    const ch = defs[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      items.push(defs.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = defs.slice(start).trim();
  if (tail) items.push(tail);
  return items;
}

export function scanUnindexedParentFks(sql: string, parentNames: readonly string[]): string[] {
  if (/^--\s*@fk-index-exists:\s*\S.{9,}/m.test(sql)) return [];
  const cleaned = stripSqlComments(sql);
  const hits: string[] = [];
  const indexed = new Map<string, Set<string>>();
  const normTbl = (raw: string) =>
    raw
      .replace(/^public\./i, '')
      .replace(/"/g, '')
      .trim()
      .toLowerCase();
  const normCol = (raw: string) => raw.replace(/"/g, '').trim().split(/\s+/)[0].toLowerCase();

  const addIdx = (rawTbl: string, rawCol: string) => {
    const tbl = normTbl(rawTbl);
    const col = normCol(rawCol);
    if (!tbl || !col) return;
    if (!indexed.has(tbl)) indexed.set(tbl, new Set());
    indexed.get(tbl)!.add(col);
  };

  const createIdxRe =
    /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?[A-Za-z0-9_"]+\s+ON\s+(?:ONLY\s+)?([A-Za-z0-9_."]+)\s*(?:USING\s+\w+\s*)?\(\s*([A-Za-z0-9_"]+)/gi;
  for (const m of cleaned.matchAll(createIdxRe)) {
    addIdx(m[1], m[2]);
  }

  for (const altPk of cleaned.matchAll(
    /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?([A-Za-z0-9_."]+)[^;]*?\b(?:PRIMARY\s+KEY|UNIQUE)\s*\(\s*([A-Za-z0-9_"]+)/gi
  )) {
    addIdx(altPk[1], altPk[2]);
  }

  const createTableRe =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."]+)\s*\(([^;]+)\)\s*(?:WITH\s*\([^;]*?\))?\s*;/gi;
  const parsedTables: Array<{ child: string; items: string[] }> = [];
  for (const tm of cleaned.matchAll(createTableRe)) {
    const rawTbl = tm[1];
    const items = splitTopLevelTableItems(tm[2]);
    parsedTables.push({ child: normTbl(rawTbl), items });
    for (const item of items) {
      const tablePk = item.match(
        /^(?:CONSTRAINT\s+[A-Za-z0-9_"]+\s+)?(?:PRIMARY\s+KEY|UNIQUE)\s*\(\s*([A-Za-z0-9_"]+)/i
      );
      if (tablePk) {
        addIdx(rawTbl, tablePk[1]);
        continue;
      }
      const colPk = item.match(
        /^("?[A-Za-z_][A-Za-z0-9_]*"?)\s+[\s\S]*?\b(?:PRIMARY\s+KEY|UNIQUE)\b/i
      );
      if (colPk && !/^(?:CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK)\b/i.test(colPk[1])) {
        addIdx(rawTbl, colPk[1]);
      }
    }
  }

  const parentsGroup = `(${parentNames.join('|')})`;

  // 1. Statement-bounded ALTER TABLE ... FOREIGN KEY (<col>) REFERENCES ...
  const alterFkRe = new RegExp(
    `ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?([A-Za-z0-9_."]+)[^;]*?FOREIGN\\s+KEY\\s*\\(\\s*([A-Za-z0-9_"]+)\\s*\\)\\s*REFERENCES\\s+(?:public\\.)?${parentsGroup}\\b`,
    'gi'
  );
  for (const m of cleaned.matchAll(alterFkRe)) {
    const child = normTbl(m[1]);
    const col = normCol(m[2]);
    const parent = m[3].toLowerCase();
    if (!indexed.get(child)?.has(col)) {
      hits.push(`${child}.${col} -> ${parent}: missing leading index in migration`);
    }
  }

  // 2. Statement-bounded ALTER TABLE ... ADD [COLUMN] <col> ... REFERENCES ...
  const addColFkRe = new RegExp(
    `ALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?([A-Za-z0-9_."]+)\\s+ADD\\s+(?:COLUMN\\s+)?(?!CONSTRAINT\\b)(?:IF\\s+NOT\\s+EXISTS\\s+)?("?[A-Za-z_][A-Za-z0-9_]*"?)[^;]*?\\bREFERENCES\\s+(?:public\\.)?${parentsGroup}\\b`,
    'gi'
  );
  for (const m of cleaned.matchAll(addColFkRe)) {
    const child = normTbl(m[1]);
    const col = normCol(m[2]);
    const parent = m[3].toLowerCase();
    if (!indexed.get(child)?.has(col)) {
      hits.push(`${child}.${col} -> ${parent}: missing leading index in migration`);
    }
  }

  // 3. CREATE TABLE inline column REFERENCES & table-level FOREIGN KEY (...) REFERENCES ...
  const tableLevelFkRe = new RegExp(
    `^(?:CONSTRAINT\\s+[A-Za-z0-9_"]+\\s+)?FOREIGN\\s+KEY\\s*\\(\\s*([A-Za-z0-9_"]+)\\s*\\)\\s*REFERENCES\\s+(?:public\\.)?${parentsGroup}\\b`,
    'i'
  );
  const inlineColFkRe = new RegExp(
    `^("?[A-Za-z_][A-Za-z0-9_]*"?)\\s+[\\s\\S]*?\\bREFERENCES\\s+(?:public\\.)?${parentsGroup}\\b`,
    'i'
  );
  for (const { child, items } of parsedTables) {
    for (const item of items) {
      const tfk = item.match(tableLevelFkRe);
      if (tfk) {
        const col = normCol(tfk[1]);
        const parent = tfk[2].toLowerCase();
        if (!indexed.get(child)?.has(col)) {
          hits.push(`${child}.${col} -> ${parent}: missing leading index in migration`);
        }
        continue;
      }
      if (/^(?:CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK)\b/i.test(item)) continue;
      const cfk = item.match(inlineColFkRe);
      if (cfk) {
        const col = normCol(cfk[1]);
        const parent = cfk[2].toLowerCase();
        if (!indexed.get(child)?.has(col)) {
          hits.push(`${child}.${col} -> ${parent}: missing leading index in migration`);
        }
      }
    }
  }

  return hits;
}
