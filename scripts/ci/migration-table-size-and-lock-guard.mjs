/**
 * PERMANENT PRE-MERGE TABLE-SIZE (rel_pages) & HOT-TABLE LOCK CI GUARD
 * (2026-12-16, Wave 2 hardening).
 *
 * Two production incidents on 2026-12-16 hit Club Arena's migration applier
 * after passing schema-only CI (empty tables, zero concurrent gameplay traffic):
 *   (A) 20261216163000 ran CREATE INDEX CONCURRENTLY on
 *       public.cash_cluster_events (5.44M pages / ~43 GB heap), hitting the
 *       applier's 600s statement_timeout, leaving an INVALID index stub, and
 *       stalling newer merged migrations for 3 hours.
 *   (B) 20261216160236 ran ALTER TABLE public.tournaments ADD COLUMN ... with
 *       lock_timeout = '1s' outside -- @install-window: daily-maintenance and
 *       hit 55P03 lock timeout 9 times in a row during live play.
 *
 * For every migration with version >= TABLE_SIZE_AND_LOCK_GUARD_FROM that does
 * not declare `-- @install-window: daily-maintenance`, this pure-ESM static
 * guard enforces two production-scale invariants before merge:
 *   1. Large-table CREATE [UNIQUE] INDEX CONCURRENTLY: refuses builds whose
 *      target table has rel_pages > MAX_ORDINARY_CONCURRENT_INDEX_PAGES (~12 GB)
 *      in production's captured table-stats.json, unless the file carries an
 *      explicit `-- @large-table-index-ok: <reason >= 16 chars>` justification
 *      OR has an extended budget in concurrentIndexBudget().
 *   2. Hot-table exclusive / write-blocking DDL: refuses ACCESS EXCLUSIVE
 *      ALTER TABLE actions, DROP TABLE, TRUNCATE, LOCK TABLE, DROP TRIGGER,
 *      and SHARE ROW EXCLUSIVE CREATE TRIGGER on HOT_ACCESS_EXCLUSIVE_TABLES,
 *      as well as any non-concurrent DROP INDEX in an ordinary migration.
 *      Strictly SHARE UPDATE EXCLUSIVE ALTER TABLE actions (SET (...),
 *      RESET (...), ALTER [COLUMN] ... SET STATISTICS ..., VALIDATE CONSTRAINT)
 *      are allowed. There is no weak bypass for hot-table exclusive locks: move
 *      the migration into `-- @install-window: daily-maintenance`.
 */
import { declaresMaintenanceWindow } from './maintenance-window-migrations.mjs';
import {
  concurrentIndexBudget,
  splitConcurrentPreamble,
} from './migration-concurrent-preamble.mjs';

export const TABLE_SIZE_AND_LOCK_GUARD_FROM = '20261216220000';

/** ~12 GB heap (8 KiB pages): safely inside the default 600s concurrent index budget. */
export const MAX_ORDINARY_CONCURRENT_INDEX_PAGES = 1_500_000;

export const HOT_ACCESS_EXCLUSIVE_TABLES = new Set([
  'public.tournaments',
  'public.tables',
  'public.table_seats',
  'public.hand_history',
  'public.hand_atomic_commits',
  'public.cash_cluster_events',
  'public.tournament_players',
  'public.club_members',
]);

export const TABLE_SIZE_AND_LOCK_GUARD_NAME =
  'table-size and hot-table lock guard (migration-table-size-and-lock-guard.mjs)';

export const LARGE_TABLE_INDEX_OK_MIN_LEN = 16;

const DEFAULT_ORDINARY_CONCURRENT_STATEMENT_MS = 600_000;
const BYTES_PER_PAGE = 8192;

const PG_IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const QUALIFIED_IDENT = String.raw`(?:(${PG_IDENT})\s*\.\s*)?(${PG_IDENT})`;

const CONCURRENT_INDEX_RE = new RegExp(
  String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?!ON\b)(${PG_IDENT})\s+)?ON\s+(?:ONLY\s+)?${QUALIFIED_IDENT}\b`,
  'i'
);

const ALTER_TABLE_RE = new RegExp(
  String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${QUALIFIED_IDENT}(?:\s*\*)?\s+([\s\S]+)$`,
  'i'
);

const CREATE_TRIGGER_RE = new RegExp(
  String.raw`^CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+${PG_IDENT}\s+[\s\S]*?(?<![A-Za-z0-9_$"])ON(?![A-Za-z0-9_$"])\s+(?:ONLY\s+)?${QUALIFIED_IDENT}\b`,
  'i'
);

const DROP_TRIGGER_RE = new RegExp(
  String.raw`^DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?${PG_IDENT}\s+ON\s+(?:ONLY\s+)?${QUALIFIED_IDENT}\b`,
  'i'
);

const ALTER_COL_STATISTICS_RE = new RegExp(
  String.raw`^ALTER\s+(?:COLUMN\s+)?${PG_IDENT}\s+SET\s+STATISTICS\s+(?:-?\d+|DEFAULT)$`,
  'i'
);

const VALIDATE_CONSTRAINT_RE = new RegExp(String.raw`^VALIDATE\s+CONSTRAINT\s+${PG_IDENT}$`, 'i');

const LARGE_TABLE_INDEX_OK_RE = /^[ \t]*--[ \t]*@large-table-index-ok:[ \t]*(\S[^\n]*)$/gim;

function unquoteIdent(raw) {
  const s = String(raw ?? '').trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/""/g, '"').toLowerCase();
  }
  return s.replace(/"/g, '').toLowerCase();
}

function qualifyTable(schemaRaw, tableRaw) {
  const schema = schemaRaw ? unquoteIdent(schemaRaw) : 'public';
  const table = unquoteIdent(tableRaw);
  return `${schema}.${table}`;
}

function summarizeStatement(stmt) {
  return String(stmt ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

/**
 * Extract the trimmed justification from `-- @large-table-index-ok: <reason>`
 * when at least LARGE_TABLE_INDEX_OK_MIN_LEN (16) non-whitespace-trimmed chars,
 * else null.
 */
export function largeTableIndexExemption(sql) {
  const text = String(sql ?? '');
  for (const m of text.matchAll(LARGE_TABLE_INDEX_OK_RE)) {
    const reason = m[1].trim();
    if (reason.length >= LARGE_TABLE_INDEX_OK_MIN_LEN) {
      return reason;
    }
  }
  return null;
}

/**
 * Convert parseTableStats() rows into a Map keyed by `schema.relname`.
 *
 * @param {Array<{schemaname: string, relname: string, est_rows?: number, rel_bytes?: number, rel_pages?: number}>} statsRows
 * @returns {Map<string, {schemaname: string, relname: string, est_rows: number, rel_bytes: number, rel_pages: number}>}
 */
export function buildTableStatsMap(statsRows) {
  const out = new Map();
  if (!Array.isArray(statsRows)) return out;
  for (const row of statsRows) {
    if (!row || typeof row !== 'object') continue;
    const schemaname = String(row.schemaname ?? '')
      .trim()
      .toLowerCase();
    const relname = String(row.relname ?? '')
      .trim()
      .toLowerCase();
    if (!schemaname || !relname) continue;
    out.set(`${schemaname}.${relname}`, row);
  }
  return out;
}

function extractRelPages(entry) {
  if (typeof entry === 'number') {
    return Number.isFinite(entry) && entry > 0 ? Math.floor(entry) : 0;
  }
  if (!entry || typeof entry !== 'object') return 0;
  const rawPages = Number(entry.rel_pages ?? 0);
  if (Number.isFinite(rawPages) && rawPages > 0) return Math.floor(rawPages);
  const rawBytes = Number(entry.rel_bytes ?? 0);
  if (Number.isFinite(rawBytes) && rawBytes > 0) {
    return Math.max(1, Math.round(rawBytes / BYTES_PER_PAGE));
  }
  return 0;
}

function lookupTablePages(tableStatsMap, qualifiedTable) {
  if (!tableStatsMap) return null;
  const key = qualifiedTable.toLowerCase();
  const bare = key.startsWith('public.') ? key.slice('public.'.length) : null;

  if (tableStatsMap instanceof Map) {
    if (tableStatsMap.has(key)) return extractRelPages(tableStatsMap.get(key));
    if (bare && tableStatsMap.has(bare)) return extractRelPages(tableStatsMap.get(bare));
    // Case-insensitive fallback if a caller passed mixed-case keys.
    for (const [k, v] of tableStatsMap.entries()) {
      const norm = String(k).trim().toLowerCase();
      if (norm === key || (bare && norm === bare)) return extractRelPages(v);
    }
    return null;
  }

  if (Array.isArray(tableStatsMap)) {
    const map = buildTableStatsMap(tableStatsMap);
    return map.has(key) ? extractRelPages(map.get(key)) : null;
  }

  if (typeof tableStatsMap === 'object') {
    for (const [k, v] of Object.entries(tableStatsMap)) {
      const norm = String(k).trim().toLowerCase();
      if (norm === key || (bare && norm === bare)) return extractRelPages(v);
    }
  }
  return null;
}

/**
 * Strip `-- ...` line comments, `/* ... *\/` (including nested) block comments,
 * and `$tag$...$tag$` dollar-quoted bodies while respecting single-quoted
 * string literals and double-quoted identifiers so function bodies and comment
 * examples never false-positive.
 */
export function stripCommentsAndDollarQuotes(sql) {
  const s = String(sql ?? '');
  let out = '';
  let i = 0;

  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];

    // Line comment: -- ... \n
    if (ch === '-' && next === '-') {
      const nl = s.indexOf('\n', i + 2);
      if (nl < 0) break;
      out += '\n';
      i = nl + 1;
      continue;
    }

    // Block comment (PostgreSQL supports nested /* ... /* ... */ ... */)
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < s.length && depth > 0) {
        if (s[i] === '/' && s[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (s[i] === '*' && s[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      out += ' ';
      continue;
    }

    // Escape string literal: E'...' / e'...' (handles \' and \\ and '')
    if ((ch === 'E' || ch === 'e') && next === "'" && !/[A-Za-z0-9_$]/.test(s[i - 1] ?? ' ')) {
      let j = i + 2;
      while (j < s.length) {
        if (s[j] === '\\') {
          j += 2;
          continue;
        }
        if (s[j] === "'") {
          if (s[j + 1] === "'") {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      out += s.slice(i, j);
      i = j;
      continue;
    }

    // Standard single-quoted string literal: '...' (handles '')
    if (ch === "'") {
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === "'") {
          if (s[j + 1] === "'") {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      out += s.slice(i, j);
      i = j;
      continue;
    }

    // Double-quoted identifier: "..." (handles "")
    if (ch === '"') {
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === '"') {
          if (s[j + 1] === '"') {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      out += s.slice(i, j);
      i = j;
      continue;
    }

    // Dollar-quoted body: $tag$...$tag$ (tag cannot begin with a digit)
    if (ch === '$' && !/[A-Za-z0-9_$]/.test(s[i - 1] ?? ' ')) {
      const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i, i + 128));
      if (m) {
        const tag = m[0];
        const close = s.indexOf(tag, i + tag.length);
        out += ' ';
        i = close < 0 ? s.length : close + tag.length;
        continue;
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

function advanceQuoted(s, i) {
  const ch = s[i];
  if ((ch === 'E' || ch === 'e') && s[i + 1] === "'" && !/[A-Za-z0-9_$]/.test(s[i - 1] ?? ' ')) {
    let j = i + 2;
    while (j < s.length) {
      if (s[j] === '\\') {
        j += 2;
        continue;
      }
      if (s[j] === "'") {
        if (s[j + 1] === "'") {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j += 1;
    }
    return s.length;
  }
  if (ch === "'") {
    let j = i + 1;
    while (j < s.length) {
      if (s[j] === "'") {
        if (s[j + 1] === "'") {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j += 1;
    }
    return s.length;
  }
  if (ch === '"') {
    let j = i + 1;
    while (j < s.length) {
      if (s[j] === '"') {
        if (s[j + 1] === '"') {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j += 1;
    }
    return s.length;
  }
  return -1;
}

function splitTopLevelBy(text, delimiter) {
  const s = String(text ?? '');
  const parts = [];
  let cur = '';
  let depth = 0;
  let i = 0;

  while (i < s.length) {
    const afterQuote = advanceQuoted(s, i);
    if (afterQuote > i) {
      cur += s.slice(i, afterQuote);
      i = afterQuote;
      continue;
    }
    const ch = s[i];
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;

    if (ch === delimiter && depth === 0) {
      const trimmed = cur.trim();
      if (trimmed) parts.push(trimmed);
      cur = '';
      i += 1;
      continue;
    }
    cur += ch;
    i += 1;
  }

  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function hasOnlyBalancedParenGroup(str, openIdx) {
  if (str[openIdx] !== '(') return false;
  let depth = 0;
  let i = openIdx;
  while (i < str.length) {
    const afterQuote = advanceQuoted(str, i);
    if (afterQuote > i) {
      i = afterQuote;
      continue;
    }
    const ch = str[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        const inner = str.slice(openIdx + 1, i).trim();
        return inner.length > 0 && i === str.length - 1;
      }
    }
    i += 1;
  }
  return false;
}

/**
 * True iff a single comma-separated ALTER TABLE action takes at most
 * SHARE UPDATE EXCLUSIVE (never blocking live readers or writers):
 *   - SET (reloption = value, ...)
 *   - RESET (reloption, ...)
 *   - ALTER [COLUMN] col SET STATISTICS <int | DEFAULT>
 *   - VALIDATE CONSTRAINT <name>
 */
function isShareUpdateExclusiveAction(rawAction) {
  const action = String(rawAction ?? '').trim();
  if (!action) return false;

  const setRelopt = /^SET\s*\(/i.exec(action);
  if (setRelopt) {
    return hasOnlyBalancedParenGroup(action, setRelopt[0].length - 1);
  }

  const resetRelopt = /^RESET\s*\(/i.exec(action);
  if (resetRelopt) {
    return hasOnlyBalancedParenGroup(action, resetRelopt[0].length - 1);
  }

  if (ALTER_COL_STATISTICS_RE.test(action)) return true;
  if (VALIDATE_CONSTRAINT_RE.test(action)) return true;

  return false;
}

function extractConcurrentIndexes(sql, strippedStatements) {
  const found = [];
  const seen = new Set();
  const add = (indexName, qualifiedTable, statement) => {
    const idx = indexName ? unquoteIdent(indexName) : null;
    const dedupeKey = idx
      ? `${qualifiedTable}::${idx}`
      : `${qualifiedTable}::${summarizeStatement(statement)}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    found.push({ index: idx, table: qualifiedTable, statement });
  };

  const preamble = splitConcurrentPreamble(sql);
  if (preamble.ok) {
    for (const entry of preamble.indexes) {
      add(entry.name, `${entry.schema}.${entry.table}`.toLowerCase(), entry.statement);
    }
  }

  for (const stmt of strippedStatements) {
    const m = CONCURRENT_INDEX_RE.exec(stmt);
    if (!m) continue;
    const idxName = m[1] ?? null;
    const qualified = qualifyTable(m[2], m[3]);
    add(idxName, qualified, stmt);
  }

  return found;
}

function parseTargetTableList(listText, { allowOnlyAndStar = false } = {}) {
  const tables = [];
  for (const rawItem of splitTopLevelBy(listText, ',')) {
    let item = rawItem.trim();
    if (allowOnlyAndStar) {
      item = item
        .replace(/^ONLY\s+/i, '')
        .replace(/\s*\*$/, '')
        .trim();
    }
    const m = new RegExp(String.raw`^${QUALIFIED_IDENT}$`).exec(item);
    if (!m) continue;
    tables.push(qualifyTable(m[1], m[2]));
  }
  return tables;
}

/**
 * The tables whose production size Check 1 has to know for this file: the
 * target of every CREATE [UNIQUE] INDEX CONCURRENTLY the size ceiling applies
 * to (same version floor, window, exemption and extended-budget rules as
 * tableSizeAndLockFindings). Empty when the ceiling asks nothing of the file.
 *
 * WHY (2026-12-16). Check 1 skips a table it has no size for, which is right
 * for a table the same pull request creates and wrong when no sizes were
 * loaded at all: with table-stats.json absent or empty the ceiling compared
 * nothing and passed everything, the same silent pass that let
 * 20261216163000 reach the 42 GB cash_cluster_events. The caller
 * (migration-guards-before-merge.mjs) uses this list to answer UNKNOWN, never
 * pass, when it has such a file and no sizes.
 *
 * @param {string} file
 * @param {string} sql
 * @returns {string[]} qualified table names, deduplicated
 */
export function sizeCheckedConcurrentIndexTables(file, sql) {
  const basename =
    String(file ?? '')
      .split('/')
      .pop() ?? '';
  const verMatch = /^(\d{14})(?:_|$)/.exec(basename);
  if (verMatch && verMatch[1] < TABLE_SIZE_AND_LOCK_GUARD_FROM) return [];
  const rawSql = String(sql ?? '');
  if (declaresMaintenanceWindow(rawSql)) return [];
  if (largeTableIndexExemption(rawSql)) return [];
  const budget = concurrentIndexBudget(basename, rawSql);
  if (budget.statementMs > DEFAULT_ORDINARY_CONCURRENT_STATEMENT_MS) return [];
  const statements = splitTopLevelBy(stripCommentsAndDollarQuotes(rawSql), ';');
  return [...new Set(extractConcurrentIndexes(rawSql, statements).map((entry) => entry.table))];
}

/**
 * Evaluate a migration for:
 *   1. Large-table CREATE [UNIQUE] INDEX CONCURRENTLY (rel_pages > MAX_ORDINARY_CONCURRENT_INDEX_PAGES)
 *   2. Hot-table ACCESS EXCLUSIVE / write-blocking DDL outside `-- @install-window: daily-maintenance`
 *
 * Returns an array of structured finding objects (empty array when skipped or clean).
 *
 * @param {string} file
 * @param {string} sql
 * @param {Map<string, any> | Array<any> | Record<string, any> | null} [tableStatsMap]
 */
export function tableSizeAndLockFindings(file, sql, tableStatsMap = null) {
  const basename =
    String(file ?? '')
      .split('/')
      .pop() ?? '';
  const verMatch = /^(\d{14})(?:_|$)/.exec(basename);
  if (verMatch && verMatch[1] < TABLE_SIZE_AND_LOCK_GUARD_FROM) {
    return [];
  }

  const rawSql = String(sql ?? '');
  if (declaresMaintenanceWindow(rawSql)) {
    return [];
  }

  const stripped = stripCommentsAndDollarQuotes(rawSql);
  const statements = splitTopLevelBy(stripped, ';');
  const findings = [];

  // ── Check 1: Large-table CREATE [UNIQUE] INDEX CONCURRENTLY ───────────────
  const largeIndexOk = largeTableIndexExemption(rawSql);
  const budget = concurrentIndexBudget(basename, rawSql);
  const hasExtendedBudget = budget.statementMs > DEFAULT_ORDINARY_CONCURRENT_STATEMENT_MS;

  if (!largeIndexOk && !hasExtendedBudget) {
    const concurrentIndexes = extractConcurrentIndexes(rawSql, statements);
    for (const entry of concurrentIndexes) {
      const relPages = lookupTablePages(tableStatsMap, entry.table);
      if (relPages === null || relPages <= MAX_ORDINARY_CONCURRENT_INDEX_PAGES) continue;
      const approxGb = ((relPages * BYTES_PER_PAGE) / 1024 ** 3).toFixed(1);
      const idxLabel = entry.index ? `${entry.index} ` : '';
      findings.push({
        guard: TABLE_SIZE_AND_LOCK_GUARD_NAME,
        kind: 'large-table-concurrent-index',
        table: entry.table,
        index: entry.index,
        relPages,
        maxPages: MAX_ORDINARY_CONCURRENT_INDEX_PAGES,
        statement: summarizeStatement(entry.statement),
        reason:
          `CREATE INDEX CONCURRENTLY ${idxLabel}on ${entry.table} targets a table exceeding the ordinary concurrent-index size ceiling ` +
          `(rel_pages=${relPages} [~${approxGb} GB] > MAX_ORDINARY_CONCURRENT_INDEX_PAGES=${MAX_ORDINARY_CONCURRENT_INDEX_PAGES}; ` +
          `risks hitting the 600s statement_timeout and leaving an INVALID index stub in production). ` +
          `Reuse an existing covering index, register an explicit extended budget in concurrentIndexBudget (scripts/ci/migration-concurrent-preamble.mjs), ` +
          `or declare "-- @large-table-index-ok: <at least 16 chars explaining why this build fits well under 600s>".`,
      });
    }
  }

  // ── Check 2: Hot-table ACCESS EXCLUSIVE / write-blocking DDL ──────────────
  for (const stmt of statements) {
    // 2a. ALTER TABLE [IF EXISTS] [ONLY] [schema.]table ...
    const alterMatch = ALTER_TABLE_RE.exec(stmt);
    if (alterMatch) {
      const qualified = qualifyTable(alterMatch[1], alterMatch[2]);
      if (HOT_ACCESS_EXCLUSIVE_TABLES.has(qualified)) {
        const actions = splitTopLevelBy(alterMatch[3], ',');
        const blockingActions = actions.filter((a) => !isShareUpdateExclusiveAction(a));
        if (actions.length === 0 || blockingActions.length > 0) {
          const actionSummary = summarizeStatement(blockingActions[0] ?? alterMatch[3]);
          findings.push({
            guard: TABLE_SIZE_AND_LOCK_GUARD_NAME,
            kind: 'hot-table-exclusive-ddl',
            table: qualified,
            statement: summarizeStatement(stmt),
            reason:
              `ALTER TABLE on hot gameplay table ${qualified} includes an ACCESS EXCLUSIVE / write-blocking action ` +
              `("${actionSummary}") outside daily-maintenance (risks repeated 55P03 lock_timeout failures or stalling live play). ` +
              `Only SHARE UPDATE EXCLUSIVE actions (SET (...), RESET (...), ALTER COLUMN ... SET STATISTICS, VALIDATE CONSTRAINT) are permitted in ordinary migrations; ` +
              `move this DDL into a migration declaring "-- @install-window: daily-maintenance" with "-- @locks: ${qualified}".`,
          });
        }
      }
      continue;
    }

    // 2b. Non-concurrent DROP INDEX (always takes ACCESS EXCLUSIVE on parent table)
    if (/^DROP\s+INDEX\b/i.test(stmt) && !/^DROP\s+INDEX\s+CONCURRENTLY\b/i.test(stmt)) {
      findings.push({
        guard: TABLE_SIZE_AND_LOCK_GUARD_NAME,
        kind: 'non-concurrent-drop-index',
        table: null,
        statement: summarizeStatement(stmt),
        reason:
          `non-concurrent DROP INDEX in an ordinary migration ("${summarizeStatement(stmt)}") always acquires ACCESS EXCLUSIVE on its parent table ` +
          `(risks 55P03 lock_timeout failures or blocking live traffic). ` +
          `Move this DROP INDEX into a migration declaring "-- @install-window: daily-maintenance" with "-- @locks: <schema>.<table>". ` +
          `DROP INDEX CONCURRENTLY is not a way round it: the applier admits only CREATE INDEX CONCURRENTLY IF NOT EXISTS before BEGIN (scripts/ci/migration-concurrent-preamble.mjs).`,
      });
      continue;
    }

    // 2c. DROP TABLE on HOT_ACCESS_EXCLUSIVE_TABLES
    const dropTableMatch = /^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]+)$/i.exec(stmt);
    if (dropTableMatch) {
      const body = dropTableMatch[1].replace(/\s+(?:CASCADE|RESTRICT)\s*$/i, '').trim();
      for (const qualified of parseTargetTableList(body)) {
        if (!HOT_ACCESS_EXCLUSIVE_TABLES.has(qualified)) continue;
        findings.push({
          guard: TABLE_SIZE_AND_LOCK_GUARD_NAME,
          kind: 'hot-table-exclusive-ddl',
          table: qualified,
          statement: summarizeStatement(stmt),
          reason:
            `DROP TABLE on hot gameplay table ${qualified} requires ACCESS EXCLUSIVE outside daily-maintenance. ` +
            `Move this DDL into a migration declaring "-- @install-window: daily-maintenance" with "-- @locks: ${qualified}".`,
        });
      }
      continue;
    }

    // 2d. TRUNCATE on HOT_ACCESS_EXCLUSIVE_TABLES
    const truncateMatch = /^TRUNCATE\s+(?:TABLE\s+)?([\s\S]+)$/i.exec(stmt);
    if (truncateMatch) {
      let body = truncateMatch[1].trim();
      for (let pass = 0; pass < 2; pass += 1) {
        body = body
          .replace(/\s+(?:CASCADE|RESTRICT)\s*$/i, '')
          .replace(/\s+(?:RESTART|CONTINUE)\s+IDENTITY\s*$/i, '')
          .trim();
      }
      for (const qualified of parseTargetTableList(body, { allowOnlyAndStar: true })) {
        if (!HOT_ACCESS_EXCLUSIVE_TABLES.has(qualified)) continue;
        findings.push({
          guard: TABLE_SIZE_AND_LOCK_GUARD_NAME,
          kind: 'hot-table-exclusive-ddl',
          table: qualified,
          statement: summarizeStatement(stmt),
          reason:
            `TRUNCATE on hot gameplay table ${qualified} requires ACCESS EXCLUSIVE outside daily-maintenance. ` +
            `Move this DDL into a migration declaring "-- @install-window: daily-maintenance" with "-- @locks: ${qualified}".`,
        });
      }
      continue;
    }

    // 2e. LOCK TABLE on HOT_ACCESS_EXCLUSIVE_TABLES
    const lockMatch = /^LOCK\s+(?:TABLE\s+)?([\s\S]+)$/i.exec(stmt);
    if (lockMatch) {
      const body = lockMatch[1]
        .replace(/\s+NOWAIT\s*$/i, '')
        .replace(/\s+IN\s+[A-Z\s]+?\s+MODE\s*$/i, '')
        .trim();
      for (const qualified of parseTargetTableList(body, { allowOnlyAndStar: true })) {
        if (!HOT_ACCESS_EXCLUSIVE_TABLES.has(qualified)) continue;
        findings.push({
          guard: TABLE_SIZE_AND_LOCK_GUARD_NAME,
          kind: 'hot-table-exclusive-ddl',
          table: qualified,
          statement: summarizeStatement(stmt),
          reason:
            `LOCK TABLE on hot gameplay table ${qualified} outside daily-maintenance risks stalling live play or hitting 55P03 lock_timeout. ` +
            `Move this statement into a migration declaring "-- @install-window: daily-maintenance" with "-- @locks: ${qualified}".`,
        });
      }
      continue;
    }

    // 2f. CREATE TRIGGER on HOT_ACCESS_EXCLUSIVE_TABLES (SHARE ROW EXCLUSIVE blocks writes)
    const createTriggerMatch = CREATE_TRIGGER_RE.exec(stmt);
    if (createTriggerMatch) {
      const qualified = qualifyTable(createTriggerMatch[1], createTriggerMatch[2]);
      if (HOT_ACCESS_EXCLUSIVE_TABLES.has(qualified)) {
        findings.push({
          guard: TABLE_SIZE_AND_LOCK_GUARD_NAME,
          kind: 'hot-table-exclusive-ddl',
          table: qualified,
          statement: summarizeStatement(stmt),
          reason:
            `CREATE TRIGGER on hot gameplay table ${qualified} acquires SHARE ROW EXCLUSIVE, blocking all concurrent INSERT/UPDATE/DELETE writes during live play ` +
            `(risks repeated 55P03 lock_timeout failures). Move this DDL into a migration declaring "-- @install-window: daily-maintenance" with "-- @locks: ${qualified}".`,
        });
      }
      continue;
    }

    // 2g. DROP TRIGGER on HOT_ACCESS_EXCLUSIVE_TABLES (ACCESS EXCLUSIVE)
    const dropTriggerMatch = DROP_TRIGGER_RE.exec(stmt);
    if (dropTriggerMatch) {
      const qualified = qualifyTable(dropTriggerMatch[1], dropTriggerMatch[2]);
      if (HOT_ACCESS_EXCLUSIVE_TABLES.has(qualified)) {
        findings.push({
          guard: TABLE_SIZE_AND_LOCK_GUARD_NAME,
          kind: 'hot-table-exclusive-ddl',
          table: qualified,
          statement: summarizeStatement(stmt),
          reason:
            `DROP TRIGGER on hot gameplay table ${qualified} acquires ACCESS EXCLUSIVE outside daily-maintenance ` +
            `(risks repeated 55P03 lock_timeout failures or stalling live play). Move this DDL into a migration declaring "-- @install-window: daily-maintenance" with "-- @locks: ${qualified}".`,
        });
      }
    }
  }

  return findings;
}
