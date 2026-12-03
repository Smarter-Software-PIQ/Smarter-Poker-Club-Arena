#!/usr/bin/env node
/**
 * ===========================================================================
 *  A MERGED MIGRATION NEVER TAKES A WRITER-BLOCKING LOCK ON A LIVE TABLE
 *  DURING PLAY (2026-12-03)
 * ===========================================================================
 *
 * WHY. 2026-12-02 22:40 UTC: DROP TRIGGER and CREATE TRIGGER on
 * smarter_private.hand_submission_dispositions held ACCESS EXCLUSIVE for 38 s.
 * fn_f06_retain_hand_continuation reads that table on every hand save; 63
 * tournament tables fenced themselves and three events stopped dealing
 * (docs/changelog/2026-12-02-a-probe-locked-the-hand-save-and-three-events-froze.md).
 * The database now refuses a manual session (ca_live_tables_refuse_manual_ddl,
 * smarter_private.ca_live_tables and ca_live_schemas) and the lock sentinel
 * cancels a holder after about 15 to 20 s. Neither stops the migration
 * applier, which is allowed to run DDL: a merged ordinary migration with the
 * same two statements installs during play. CLAUDE.md DDL rule 10 already
 * says such a file waits for the daily break; this is that rule read from the
 * file before it merges.
 *
 * WHAT IT REFUSES. A migration this branch adds or changes, relative to its
 * base, that does not carry `-- @install-window: daily-maintenance` and
 * contains a statement taking SHARE, SHARE ROW EXCLUSIVE, EXCLUSIVE or ACCESS
 * EXCLUSIVE on
 *   (a) any relation in a live schema (LIVE_SCHEMAS), except a table the same
 *       file created above with a plain CREATE TABLE, or
 *   (b) a public table in the hot registry (LIVE_TABLES).
 *
 * DETECTED: ALTER TABLE (every form except VALIDATE CONSTRAINT and ALTER
 * COLUMN ... SET STATISTICS alone), a foreign key REFERENCES to a live table
 * from ALTER TABLE or CREATE TABLE, CREATE TABLE ... PARTITION OF / INHERITS a
 * live table, DROP TABLE, TRUNCATE, CREATE / DROP / ALTER TRIGGER, CREATE
 * INDEX and DROP INDEX without CONCURRENTLY, REINDEX without CONCURRENTLY,
 * CLUSTER, VACUUM FULL, REFRESH MATERIALIZED VIEW without CONCURRENTLY, LOCK
 * TABLE in a writer-blocking mode, CREATE / ALTER / DROP RULE and POLICY.
 * Statements are read at file level and inside DO blocks. Dynamic SQL is read
 * on a best-effort basis: string literals of an EXECUTE statement (format()
 * included) and of the assignments to a variable an EXECUTE names.
 *
 * NOT DETECTED: a statement inside a function the file creates and then
 * calls; SQL assembled from table data or built outside the EXECUTE statement
 * and its variable; locks taken by cascade (DROP FUNCTION / TYPE / SCHEMA ...
 * CASCADE, DROP TABLE of a table holding a foreign key to a live table); CREATE
 * OR REPLACE VIEW, ALTER INDEX, ALTER SEQUENCE; set_config('search_path').
 * The database guards stay the last word for those.
 *
 * THREE OUTCOMES (CLAUDE.md 10.86). 0 pass. 1 refuse. 2 could not tell: the
 * diff could not be read, or a statement of a blocking kind names a relation
 * the check cannot resolve (a name built at run time, a DROP INDEX whose table
 * no migration on the tree names, an unqualified name under a search_path that
 * includes a live schema). Could-not-tell fails the step and is never printed
 * as OK. The author resolves it with the window annotation or by stating the
 * relations on one header line:
 *
 *     -- @ddl-lock-targets: public.some_table, public.other_table
 *
 * which the check then judges like any other target.
 *
 * Usage: node scripts/ci/check-migration-live-table-locks.mjs [base] [--all] [--files f1 f2 ...]
 * The base is the argument, else CA_GATE_BASE (merge group), else
 * origin/$GITHUB_BASE_REF, else origin/main. No base is could-not-tell.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { classifyMigration } from './recording-only.mjs';
import { WINDOW_ANNOTATION, windowDeclaration } from './maintenance-window-migrations.mjs';
import { supersededBy } from './check-migrations-are-live.mjs';

/** Schemas in which every relation is live: the rows of smarter_private.ca_live_schemas. */
export const LIVE_SCHEMAS = Object.freeze(['smarter_private']);

/** Hot public tables: the rows of smarter_private.ca_live_tables. */
export const LIVE_TABLES = Object.freeze([
  'tournaments',
  'tournament_players',
  'tournament_bounties',
  'tables',
  'table_seats',
  'table_hole_cards',
  'hand_history',
  'hand_atomic_commits',
  'hand_state_snapshots',
  'hand_projection_outbox',
  'ca_settlements',
  'settlement_idempotency_keys',
  'ca_hand_facts',
  'ca_hand_transfers',
  'engine_table_leases',
  'engine_tournament_leases',
  'cash_games',
  'cash_player_session',
  'lightning_reservation',
  'lightning_pool_slot',
  'lightning_hand_player',
  'clubs',
  'club_members',
  'club_wallets',
  'unions',
  'union_wallets',
  'bbj_pools',
  'wallets',
  'diamond_wallets',
  'chip_transactions',
  'profiles',
]);

export const TARGETS_ANNOTATION = '-- @ddl-lock-targets:';
export const EXIT_PASS = 0;
export const EXIT_REFUSE = 1;
export const EXIT_COULD_NOT_TELL = 2;

const MIGRATION_DIR = 'supabase/migrations';
const DYN = '__dyn__';
const ID = '(?:"[^"]+"|[a-z_][\\w$]*)';
const REL = `${ID}(?:\\s*\\.\\s*${ID})?`;
/** Where a command can start inside one `;`-delimited piece of SQL or PL/pgSQL. */
const CMD = '(?:^|\\b(?:then|else|begin|loop|do)\\s)\\s*';
const NON_BLOCKING_LOCK_MODES = new Set([
  'access share',
  'row share',
  'row exclusive',
  'share update exclusive',
]);
const re = (source, flags = 'i') => new RegExp(source, flags);

/**
 * The text a migration executes at install, same length as the file so every
 * offset is a file offset: comments, string literals and dollar-quoted bodies
 * are blanked, except a DO block's body, which is statements the file runs.
 * Every blanked literal is returned for the dynamic SQL pass.
 */
export function maskExecuted(sql) {
  const src = String(sql);
  const out = src.split('');
  const literals = [];
  const blank = (a, b) => {
    for (let k = a; k < b && k < out.length; k += 1) if (out[k] !== '\n') out[k] = ' ';
  };
  const walk = (from, to) => {
    let i = from;
    let stmtStart = from;
    while (i < to) {
      const c = src[i];
      const n = src[i + 1];
      if (c === '-' && n === '-') {
        let e = src.indexOf('\n', i);
        if (e < 0 || e > to) e = to;
        blank(i, e);
        i = e;
        continue;
      }
      if (c === '/' && n === '*') {
        let j = i + 2;
        let depth = 1;
        while (j < to && depth > 0) {
          if (src.startsWith('/*', j)) {
            depth += 1;
            j += 2;
          } else if (src.startsWith('*/', j)) {
            depth -= 1;
            j += 2;
          } else j += 1;
        }
        blank(i, j);
        i = j;
        continue;
      }
      if (c === "'") {
        const escapes = /[eE]/.test(src[i - 1] ?? '') && !/[\w$]/.test(src[i - 2] ?? ' ');
        let j = i + 1;
        while (j < to) {
          if (escapes && src[j] === '\\') {
            j += 2;
            continue;
          }
          if (src[j] === "'") {
            if (src[j + 1] === "'") {
              j += 2;
              continue;
            }
            j += 1;
            break;
          }
          j += 1;
        }
        literals.push({ start: i, end: j, value: src.slice(i + 1, j - 1).replace(/''/g, "'") });
        blank(i, j);
        i = j;
        continue;
      }
      if (c === '"') {
        let j = src.indexOf('"', i + 1);
        if (j < 0 || j > to) j = to;
        i = j + 1;
        continue;
      }
      if (c === '$' && !/[A-Za-z0-9_$]/.test(src[i - 1] ?? ' ')) {
        const m = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i, i + 80));
        if (m) {
          const tag = m[0];
          const bodyStart = i + tag.length;
          let close = src.indexOf(tag, bodyStart);
          if (close < 0 || close > to) close = to;
          const head = out.slice(stmtStart, i).join('').trim();
          const end = Math.min(close + tag.length, to);
          blank(i, bodyStart);
          if (/(?:^|\s)do(?:\s+language\s+[a-z_]+)?$/i.test(head)) walk(bodyStart, close);
          else {
            literals.push({ start: i, end, value: src.slice(bodyStart, close) });
            blank(bodyStart, close);
          }
          blank(close, end);
          i = end;
          continue;
        }
      }
      if (c === ';') stmtStart = i + 1;
      i += 1;
    }
  };
  walk(0, src.length);
  return { masked: out.join(''), literals };
}

function statements(masked) {
  const list = [];
  let start = 0;
  for (let i = 0; i <= masked.length; i += 1) {
    if (i < masked.length && masked[i] !== ';') continue;
    const text = masked.slice(start, i);
    if (text.trim()) list.push({ text, start });
    start = i + 1;
  }
  return list;
}

function splitTop(text) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

const normalize = (rel) =>
  String(rel)
    .replace(/\s*\.\s*/g, '.')
    .replace(/"/g, '')
    .toLowerCase();

function relList(text) {
  return splitTop(text)
    .map((part) => re(`^(?:only\\s+)?(${REL})`).exec(part)?.[1])
    .filter(Boolean);
}

/**
 * The ALTER TABLE subcommands PostgreSQL runs under SHARE UPDATE EXCLUSIVE,
 * which blocks no reader or writer: VALIDATE CONSTRAINT, SET STATISTICS,
 * CLUSTER ON, SET WITHOUT CLUSTER, and SET / RESET of fillfactor,
 * parallel_workers and (toast.)autovacuum_* storage parameters only. Anything
 * else, or a parameter list mixing in another name, is treated as blocking.
 */
const LIGHT_PARAM = /^(?:toast\.)?autovacuum_[a-z_]+$|^fillfactor$|^parallel_workers$/;
export function isShareUpdateExclusiveForm(sub) {
  const s = String(sub).replace(/\s+/g, ' ').trim();
  if (re(`^validate constraint ${ID}$`).test(s)) return true;
  if (re(`^alter (?:column )?${ID} set statistics -?\\d+$`).test(s)) return true;
  if (re(`^cluster on ${ID}$`).test(s) || /^set without cluster$/i.test(s)) return true;
  const params = /^(set|reset) ?\((.*)\)$/i.exec(s);
  if (!params) return false;
  const names = splitTop(params[2]).map((p) =>
    p.split('=')[0].trim().replace(/"/g, '').toLowerCase()
  );
  return names.length > 0 && names.every((n) => LIGHT_PARAM.test(n));
}

/**
 * Every lock of a blocking kind one statement takes, before any relation is
 * judged: { kind, mode, rels, indexes, everything, at }.
 */
export function statementLocks(
  stmt,
  ctx = { created: new Set(), maybeCreated: new Set(), indexTable: new Map() }
) {
  const found = [];
  const add = (kind, mode, at, extra) => found.push({ kind, mode, at, rels: [], ...extra });
  let m;

  const createTrigger = re(
    `\\bcreate\\s+(?:or\\s+replace\\s+)?(?:constraint\\s+)?trigger\\s+${ID}[\\s\\S]*?\\bon\\s+(${REL})`
  ).exec(stmt);
  if (createTrigger)
    add('CREATE TRIGGER', 'SHARE ROW EXCLUSIVE', createTrigger.index, { rels: [createTrigger[1]] });
  if ((m = re(`\\bdrop\\s+trigger\\s+(?:if\\s+exists\\s+)?${ID}\\s+on\\s+(${REL})`).exec(stmt)))
    add('DROP TRIGGER', 'ACCESS EXCLUSIVE', m.index, { rels: [m[1]] });
  if ((m = re(`\\balter\\s+trigger\\s+${ID}\\s+on\\s+(${REL})`).exec(stmt)))
    add('ALTER TRIGGER', 'ACCESS EXCLUSIVE', m.index, { rels: [m[1]] });

  if (
    (m = re(
      `\\balter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(${REL})\\s*\\*?([\\s\\S]*)$`
    ).exec(stmt))
  ) {
    const subs = splitTop(m[2]);
    const light = subs.length > 0 && subs.every(isShareUpdateExclusiveForm);
    if (!light) add('ALTER TABLE', 'ACCESS EXCLUSIVE', m.index, { rels: [m[1]] });
    for (const r of m[2].matchAll(re(`\\breferences\\s+(${REL})`, 'gi')))
      add('ALTER TABLE ... REFERENCES', 'SHARE ROW EXCLUSIVE', m.index, { rels: [r[1]] });
  }

  if (
    (m = re(
      `\\bcreate\\s+((?:global\\s+|local\\s+)?temp(?:orary)?\\s+)?(?:unlogged\\s+)?table\\s+(if\\s+not\\s+exists\\s+)?(${REL})([\\s\\S]*)$`
    ).exec(stmt)) &&
    !m[1]
  ) {
    const self = normalize(m[3]);
    const others = (list) => list.filter((r) => normalize(r) !== self);
    const refs = [...m[4].matchAll(re(`\\breferences\\s+(${REL})`, 'gi'))].map((r) => r[1]);
    if (others(refs).length)
      add('CREATE TABLE ... REFERENCES', 'SHARE ROW EXCLUSIVE', m.index, { rels: others(refs) });
    const parent = re(`\\bpartition\\s+of\\s+(${REL})`).exec(m[4]);
    if (parent)
      add('CREATE TABLE ... PARTITION OF', 'ACCESS EXCLUSIVE', m.index, { rels: [parent[1]] });
    const inherits = /\binherits\s*\(([^)]*)\)/i.exec(m[4]);
    if (inherits)
      add('CREATE TABLE ... INHERITS', 'SHARE UPDATE EXCLUSIVE or stronger', m.index, {
        rels: relList(inherits[1]),
      });
    // A plain CREATE TABLE fails if the table exists, so the table is new.
    const made = self.includes('.') ? self : `public.${self}`;
    if (m[2]) ctx.maybeCreated.add(made);
    else ctx.created.add(made);
  }

  if ((m = re(`\\bdrop\\s+table\\s+(?:if\\s+exists\\s+)?([\\s\\S]*)$`).exec(stmt)))
    add('DROP TABLE', 'ACCESS EXCLUSIVE', m.index, {
      rels: relList(m[1].replace(/\b(?:cascade|restrict)\s*$/i, '')),
    });

  if (
    !createTrigger &&
    !/\b(?:grant|revoke)\b/i.test(stmt) &&
    (m = re(`${CMD}truncate\\s+(?:table\\s+)?([\\s\\S]*)$`).exec(stmt))
  )
    add('TRUNCATE', 'ACCESS EXCLUSIVE', m.index, {
      rels: relList(
        m[1].replace(/\b(?:restart\s+identity|continue\s+identity|cascade|restrict)\b/gi, ' ')
      ),
    });

  if (
    (m = re(
      `\\bcreate\\s+(?:unique\\s+)?index\\s+(concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?(?:(${ID})\\s+)?on\\s+(?:only\\s+)?(${REL})`
    ).exec(stmt))
  ) {
    if (m[2]) ctx.indexTable.set(normalize(m[2]), normalize(m[3]));
    if (!m[1]) add('CREATE INDEX without CONCURRENTLY', 'SHARE', m.index, { rels: [m[3]] });
  }
  if (
    (m = re(`\\bdrop\\s+index\\s+(concurrently\\s+)?(?:if\\s+exists\\s+)?([\\s\\S]*)$`).exec(
      stmt
    )) &&
    !m[1]
  )
    add('DROP INDEX without CONCURRENTLY', 'ACCESS EXCLUSIVE', m.index, {
      indexes: relList(m[2].replace(/\b(?:cascade|restrict)\s*$/i, '')),
    });

  if (
    (m = re(
      `${CMD}reindex\\s*(?:\\([^)]*\\)\\s*)?(table|index|schema|database|system)\\s+(?:concurrently\\s+)?(${REL})?`
    ).exec(stmt)) &&
    !/\bconcurrently\b/i.test(stmt)
  ) {
    const what = m[1].toLowerCase();
    const kind = `REINDEX ${what.toUpperCase()} without CONCURRENTLY`;
    if (what === 'table') add(kind, 'SHARE', m.index, { rels: [m[2] ?? DYN] });
    else if (what === 'index') add(kind, 'ACCESS EXCLUSIVE', m.index, { indexes: [m[2] ?? DYN] });
    else if (what === 'schema') add(kind, 'SHARE', m.index, { schema: normalize(m[2] ?? DYN) });
    else add(kind, 'SHARE', m.index, { everything: true });
  }

  if ((m = re(`${CMD}cluster\\b\\s*(?:\\([^)]*\\)\\s*)?(?:verbose\\s+)?(${REL})?`).exec(stmt)))
    add('CLUSTER', 'ACCESS EXCLUSIVE', m.index, m[1] ? { rels: [m[1]] } : { everything: true });

  if ((m = re(`${CMD}vacuum\\b([\\s\\S]*)$`).exec(stmt)) && /\bfull\b/i.test(m[1])) {
    const rest = m[1]
      .replace(/^\s*\([^)]*\)/, ' ')
      .replace(/\b(?:full|freeze|verbose|analyze|analyse)\b/gi, ' ')
      .trim();
    add(
      'VACUUM FULL',
      'ACCESS EXCLUSIVE',
      m.index,
      rest ? { rels: relList(rest) } : { everything: true }
    );
  }

  if (
    (m = re(`\\brefresh\\s+materialized\\s+view\\s+(concurrently\\s+)?(${REL})`).exec(stmt)) &&
    !m[1]
  )
    add('REFRESH MATERIALIZED VIEW without CONCURRENTLY', 'ACCESS EXCLUSIVE', m.index, {
      rels: [m[2]],
    });

  if (
    (m = re(
      `${CMD}lock\\s+(?:table\\s+)?([\\s\\S]*?)(?:\\bin\\s+([a-z\\s]+?)\\s+mode\\b[\\s\\S]*|\\bnowait\\s*)?$`
    ).exec(stmt))
  ) {
    const mode = (m[2] ?? 'access exclusive').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!NON_BLOCKING_LOCK_MODES.has(mode))
      add('LOCK TABLE', mode.toUpperCase(), m.index, { rels: relList(m[1]) });
  }

  if (
    (m = re(
      `\\bcreate\\s+(?:or\\s+replace\\s+)?rule\\s+${ID}\\s+as\\s+on\\s+[a-z]+\\s+to\\s+(${REL})`
    ).exec(stmt))
  )
    add('CREATE RULE', 'ACCESS EXCLUSIVE', m.index, { rels: [m[1]] });
  if (
    (m = re(`\\b(drop|alter)\\s+rule\\s+(?:if\\s+exists\\s+)?${ID}\\s+on\\s+(${REL})`).exec(stmt))
  )
    add(`${m[1].toUpperCase()} RULE`, 'ACCESS EXCLUSIVE', m.index, { rels: [m[2]] });
  if (
    (m = re(
      `\\b(create|alter|drop)\\s+policy\\s+(?:if\\s+exists\\s+)?${ID}\\s+on\\s+(${REL})`
    ).exec(stmt))
  )
    add(`${m[1].toUpperCase()} POLICY`, 'ACCESS EXCLUSIVE', m.index, { rels: [m[2]] });

  return found;
}

/** 'live' with the relation's name, 'ok', or 'unknown' with why. */
function judgeRelation(raw, ctx) {
  const rel = normalize(raw);
  const [a, b] = rel.includes('.') ? rel.split('.') : [null, rel];
  const dynamic = (s) => s !== null && s.includes(DYN);
  if (a !== null && !dynamic(a) && a !== 'public' && !ctx.liveSchemas.has(a))
    return { verdict: 'ok' };
  if (dynamic(a) || dynamic(b))
    return { verdict: 'unknown', why: 'the relation name is built at run time' };
  if (a !== null && ctx.liveSchemas.has(a)) {
    if (ctx.created.has(rel)) return { verdict: 'ok' };
    return {
      verdict: 'live',
      relation: rel,
      why:
        `every relation in schema ${a} is live` +
        (ctx.maybeCreated.has(rel)
          ? ' (if this file is what creates the table, write a plain CREATE TABLE without IF NOT EXISTS: only that proves the table is new)'
          : ''),
    };
  }
  if (ctx.liveTables.has(b))
    return { verdict: 'live', relation: `public.${b}`, why: 'it is in the hot table registry' };
  if (a === null && ctx.liveSearchPath && !ctx.created.has(`public.${b}`))
    return {
      verdict: 'unknown',
      why: `the name is unqualified under a search_path that includes ${ctx.liveSearchPath}`,
    };
  return { verdict: 'ok' };
}

function judgeIndex(raw, ctx) {
  const idx = normalize(raw);
  if (idx.includes(DYN))
    return [{ verdict: 'unknown', why: 'the index name is built at run time' }];
  const [schema, name] = idx.includes('.') ? idx.split('.') : [null, idx];
  if (schema !== null && ctx.liveSchemas.has(schema))
    return [
      {
        verdict: 'live',
        relation: `the table of ${idx}`,
        why: `every relation in schema ${schema} is live`,
      },
    ];
  if (schema !== null && schema !== 'public') return [{ verdict: 'ok' }];
  const tables = ctx.indexTable.has(name) ? [ctx.indexTable.get(name)] : ctx.resolveIndex(name);
  if (tables.length === 0)
    return [
      { verdict: 'unknown', why: `no migration on the tree says which table index ${name} is on` },
    ];
  return tables.map((t) => judgeRelation(t, ctx));
}

/** One header line of schema-qualified relations, or null. Throws when malformed. */
export function declaredLockTargets(sql) {
  const lines = String(sql)
    .split('\n')
    .filter((l) => /@ddl-lock-targets/.test(l));
  if (lines.length === 0) return null;
  const m = /^--[ \t]*@ddl-lock-targets:[ \t]*(.+?)[ \t]*$/.exec(lines[0]);
  const names = m ? m[1].split(',').map((s) => s.trim()) : [];
  if (
    lines.length !== 1 ||
    names.length === 0 ||
    !names.every((n) => /^[a-z_][a-z0-9_$]*\.[a-z_][a-z0-9_$]*$/.test(n))
  )
    throw new Error(
      `a lock target declaration must be exactly one line "${TARGETS_ANNOTATION} schema.relation, schema.relation"`
    );
  return names;
}

const lineAt = (src, offset) => {
  let line = 1;
  for (let i = 0; i < offset && i < src.length; i += 1) if (src[i] === '\n') line += 1;
  return line;
};
const snippet = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 160);

function dynamicText(masked, literals, from, to) {
  const inside = literals.filter((l) => l.start >= from && l.start < to);
  let text = '';
  let prevEnd = null;
  for (const lit of inside) {
    if (prevEnd !== null) text += /\|\|/.test(masked.slice(prevEnd, lit.start)) ? DYN : '\n;\n';
    text += lit.value.replace(/%(?:\d+\$)?[IsL]/g, DYN);
    prevEnd = lit.end;
  }
  if (prevEnd !== null && /\|\|/.test(masked.slice(prevEnd, to))) text += DYN;
  return text;
}

function scan(sql, ctx, findings, dynamicLine = null, depth = 0) {
  const src = String(sql);
  const { masked, literals } = maskExecuted(src);
  const stmts = statements(masked);
  for (const stmt of stmts) {
    const path = /^\s*set\s+(?:local\s+|session\s+)?search_path\s*(?:=|to)\s*([\s\S]*)$/i.exec(
      stmt.text
    );
    if (path) {
      const named = path[1].split(',').map((s) => normalize(s.trim()));
      ctx.liveSearchPath = named.find((s) => ctx.liveSchemas.has(s)) ?? null;
    }
    for (const lock of statementLocks(stmt.text, ctx)) {
      const at = stmt.start + lock.at + Math.max(0, stmt.text.slice(lock.at).search(/\S/));
      const base = {
        line: dynamicLine ?? lineAt(src, at),
        kind: lock.kind,
        mode: lock.mode,
        dynamic: dynamicLine !== null,
        statement: snippet(src.slice(at, stmt.start + stmt.text.length)),
      };
      const verdicts = [
        ...lock.rels.map((r) => judgeRelation(r, ctx)),
        ...(lock.indexes ?? []).flatMap((i) => judgeIndex(i, ctx)),
      ];
      if (lock.everything)
        verdicts.push({
          verdict: 'live',
          relation: 'every table it reaches',
          why: 'no relation is named, so the live tables are included',
        });
      if (lock.schema !== undefined) {
        if (lock.schema.includes(DYN))
          verdicts.push({ verdict: 'unknown', why: 'the schema name is built at run time' });
        else if (lock.schema === 'public' || ctx.liveSchemas.has(lock.schema))
          verdicts.push({
            verdict: 'live',
            relation: `every table in ${lock.schema}`,
            why: 'the schema holds live tables',
          });
      }
      if (verdicts.length === 0 && lock.rels.length === 0 && !lock.indexes)
        verdicts.push({
          verdict: 'unknown',
          why: 'the statement names no relation the check can read',
        });
      for (const v of verdicts)
        if (v.verdict !== 'ok')
          findings.push({ ...base, verdict: v.verdict, relation: v.relation ?? null, why: v.why });
    }
    if (depth >= 3) continue;
    const exec = /\bexecute\b(?!\s+(?:function|procedure)\b)/i.exec(stmt.text);
    if (!exec) continue;
    const from = stmt.start + exec.index;
    const to = stmt.start + stmt.text.length;
    const line = dynamicLine ?? lineAt(src, from);
    let text = dynamicText(masked, literals, from, to);
    const variable = /^execute\s+([a-z_][\w$]*)\s*(?:using\b[\s\S]*|into\b[\s\S]*)?$/i.exec(
      stmt.text.slice(exec.index).trim()
    );
    if (variable)
      for (const other of stmts) {
        const set = re(`\\b${variable[1].replace(/\$/g, '\\$')}\\b[\\w\\s]*:=`).exec(other.text);
        if (!set) continue;
        text += `\n;\n${dynamicText(masked, literals, other.start + set.index, other.start + other.text.length)}`;
      }
    if (text.trim()) scan(text, ctx, findings, line, depth + 1);
  }
}

/**
 * Judge one migration. outcome: 'exempt' (declares the daily window), 'pass',
 * 'refuse', or 'unknown' (could not tell; never a pass).
 */
export function checkMigration(file, sql, options = {}) {
  const ctx = {
    liveSchemas: new Set(options.liveSchemas ?? LIVE_SCHEMAS),
    liveTables: new Set(options.liveTables ?? LIVE_TABLES),
    resolveIndex: options.resolveIndex ?? (() => []),
    created: new Set(),
    maybeCreated: new Set(),
    indexTable: new Map(),
    liveSearchPath: null,
  };
  let window;
  let declared;
  try {
    window = windowDeclaration(sql);
    declared = declaredLockTargets(sql);
  } catch (error) {
    return { file, outcome: 'refuse', findings: [], problem: error.message };
  }
  if (window === 'daily-maintenance') return { file, outcome: 'exempt', findings: [] };
  const findings = [];
  scan(sql, ctx, findings);
  let resolved = findings;
  if (declared !== null) {
    // The author stated what the unreadable statements lock: judge that instead.
    resolved = findings.filter((f) => f.verdict === 'live');
    for (const name of declared) {
      const v = judgeRelation(name, { ...ctx, liveSearchPath: null });
      if (v.verdict === 'live')
        resolved.push({
          line: lineAt(sql, String(sql).indexOf('@ddl-lock-targets')),
          kind: 'declared lock target',
          mode: 'writer-blocking',
          dynamic: false,
          statement: `${TARGETS_ANNOTATION} ${declared.join(', ')}`,
          verdict: 'live',
          relation: v.relation,
          why: v.why,
        });
    }
  }
  const outcome = resolved.some((f) => f.verdict === 'live')
    ? 'refuse'
    : resolved.some((f) => f.verdict === 'unknown')
      ? 'unknown'
      : 'pass';
  return { file, outcome, findings: resolved };
}

/**
 * The .sql files under dir whose text contains needle, sorted. Reading all
 * ~7,000 migrations from Node takes minutes on a loaded Mac, so ask git grep
 * (tracked and untracked files) first; if git cannot answer, read every file.
 */
function filesNaming(needle, dir) {
  try {
    const out = execFileSync(
      'git',
      ['grep', '--untracked', '-l', '-F', needle, '--', `${dir}/*.sql`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }
    );
    return out
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.endsWith('.sql'))
      .map((l) => l.slice(l.lastIndexOf('/') + 1))
      .sort();
  } catch (error) {
    // git grep exits 1 with no output when nothing matches.
    if (error.status === 1 && !String(error.stderr ?? '').trim()) return [];
    return readdirSync(dir)
      .filter((x) => x.endsWith('.sql'))
      .sort();
  }
}

/**
 * The rows the migrations on the tree put in smarter_private.<registry>
 * (ca_live_schemas or ca_live_tables): the first value of every row of every
 * INSERT INTO it, in file order. Returns { rows, problems }: a DELETE, UPDATE
 * or TRUNCATE of the registry, or an INSERT whose rows cannot be read, is a
 * problem (could not tell), never silently ignored.
 */
export function liveRegistryRowsOnTree(registry, dir = MIGRATION_DIR) {
  const rows = new Set();
  const problems = [];
  const name = `smarter_private\\.${registry}\\b`;
  for (const f of filesNaming(registry, dir)) {
    const sql = readFileSync(join(dir, f), 'utf8');
    if (!sql.includes(registry)) continue;
    const { masked } = maskExecuted(sql);
    for (const stmt of statements(masked)) {
      const text = sql.slice(stmt.start, stmt.start + stmt.text.length);
      if (
        re(`\\b(?:delete\\s+from|update|truncate(?:\\s+table)?)\\s+(?:only\\s+)?${name}`).test(
          stmt.text
        )
      )
        problems.push(`${f}: changes ${registry} other than by INSERT`);
      if (!re(`\\binsert\\s+into\\s+${name}`).test(stmt.text)) continue;
      const values = /\bvalues\b([\s\S]*)$/i.exec(text);
      if (!values) {
        problems.push(`${f}: an INSERT INTO ${registry} without a VALUES list`);
        continue;
      }
      const tuples = [...values[1].matchAll(/\(\s*'((?:[^']|'')*)'/g)].map((m) => m[1]);
      if (tuples.length === 0)
        problems.push(`${f}: an INSERT INTO ${registry} whose rows cannot be read`);
      tuples.forEach((t) => rows.add(t));
    }
  }
  return { rows: [...rows].sort(), problems };
}

// -- command line -----------------------------------------------------------

function git(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
}

function couldNotTell(message) {
  console.error(`[check-migration-live-table-locks] COULD NOT TELL: ${message}`);
  console.error('   This is not a pass.');
  process.exit(EXIT_COULD_NOT_TELL);
}

function resolveBase(args) {
  const explicit = args.find((a) => !a.startsWith('--'));
  const b = process.env.GITHUB_BASE_REF;
  // A merge group has no GITHUB_BASE_REF; ci.yml binds its base in CA_GATE_BASE.
  const group = process.env.CA_GATE_BASE;
  for (const ref of [explicit, group, b && `origin/${b}`, 'origin/main'].filter(Boolean)) {
    try {
      git(['rev-parse', '--verify', `${ref}^{commit}`]);
      return ref;
    } catch {
      if (ref === explicit || ref === group)
        couldNotTell(`the base "${ref}" is not a commit in this checkout.`);
    }
  }
  return couldNotTell(
    'no base to compare against (origin/main is absent). Fetch it or pass a base commit.'
  );
}

function changedMigrations(base) {
  const names = new Set();
  const collect = (out) => {
    for (const l of out.split('\n')) if (l.trim()) names.add(l.trim());
  };
  try {
    try {
      collect(
        git([
          'diff',
          '--no-renames',
          '--name-only',
          '--diff-filter=AM',
          `${base}...HEAD`,
          '--',
          MIGRATION_DIR,
        ])
      );
    } catch {
      collect(
        git([
          'diff',
          '--no-renames',
          '--name-only',
          '--diff-filter=AM',
          base,
          'HEAD',
          '--',
          MIGRATION_DIR,
        ])
      );
    }
    collect(
      git(['diff', '--no-renames', '--name-only', '--diff-filter=AM', 'HEAD', '--', MIGRATION_DIR])
    );
    collect(git(['ls-files', '--others', '--exclude-standard', '--', MIGRATION_DIR]));
  } catch (error) {
    couldNotTell(
      `cannot diff against "${base}" (${String(error.message).split('\n')[0]}). ` +
        'Give the job fetch-depth: 0 or pass an explicit base commit.'
    );
  }
  return [...names].filter((n) => n.startsWith(`${MIGRATION_DIR}/`) && n.endsWith('.sql')).sort();
}

/** Which tables any migration on the tree has put an index of this name on. */
export function corpusIndexResolver(dir = MIGRATION_DIR) {
  let map = null;
  return (name) => {
    if (map === null) {
      map = new Map();
      const pattern = re(
        `\\bcreate\\s+(?:unique\\s+)?index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?(${ID})\\s+on\\s+(?:only\\s+)?(${REL})`,
        'gi'
      );
      for (const f of readdirSync(dir)) {
        if (!f.endsWith('.sql')) continue;
        const sql = readFileSync(join(dir, f), 'utf8');
        if (!/index/i.test(sql)) continue;
        for (const m of sql.matchAll(pattern)) {
          const key = normalize(m[1]);
          if (!map.has(key)) map.set(key, new Set());
          map.get(key).add(normalize(m[2]));
        }
      }
    }
    return [...(map.get(name) ?? [])];
  };
}

function main() {
  const args = process.argv.slice(2);
  const filesAt = args.indexOf('--files');
  let files;
  let scope;
  if (filesAt >= 0) {
    files = args.slice(filesAt + 1);
    scope = 'named file(s)';
  } else if (args.includes('--all')) {
    files = readdirSync(MIGRATION_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .map((f) => `${MIGRATION_DIR}/${f}`);
    scope = 'every migration on the tree';
  } else {
    const base = resolveBase(args);
    files = changedMigrations(base);
    scope = `migration(s) added or changed against ${base}`;
  }
  const dirFiles = existsSync(MIGRATION_DIR) ? readdirSync(MIGRATION_DIR) : [];
  const resolveIndex = corpusIndexResolver();
  const results = [];
  let skipped = 0;
  for (const file of files) {
    if (!existsSync(file)) couldNotTell(`${file} is in the diff but not in the working tree.`);
    const sql = readFileSync(file, 'utf8');
    if (
      filesAt < 0 &&
      (classifyMigration(file).manifestMatched === true || supersededBy(sql, dirFiles))
    ) {
      skipped += 1;
      continue;
    }
    results.push(checkMigration(file, sql, { resolveIndex }));
  }
  const refused = results.filter((r) => r.outcome === 'refuse');
  const unknown = results.filter((r) => r.outcome === 'unknown');
  const report = (r) => {
    if (r.problem) console.error(`  ${r.file}: ${r.problem}`);
    for (const f of r.findings) {
      const where = f.dynamic
        ? `${r.file}:${f.line} (dynamic SQL run by EXECUTE)`
        : `${r.file}:${f.line}`;
      if (f.verdict === 'live')
        console.error(
          `  ${where}\n    ${f.kind} takes ${f.mode} on ${f.relation}: ${f.why}.\n    ${f.statement}`
        );
      else console.error(`  ${where}\n    ${f.kind} (${f.mode}): ${f.why}.\n    ${f.statement}`);
    }
  };
  if (refused.length > 0) {
    console.error(
      '[check-migration-live-table-locks] REFUSED: a migration would take a writer-blocking lock on a live table during play.'
    );
    refused.forEach(report);
    console.error('');
    console.error(
      '  Every hand save reads these tables. The lock queues every reader and writer behind it'
    );
    console.error(
      '  (2026-12-02: 38 s on smarter_private.hand_submission_dispositions fenced 63 tournament tables).'
    );
    console.error(
      '  Remedy, CLAUDE.md Production DDL policy rule 10: put this line on a line of its own in the header,'
    );
    console.error(`      ${WINDOW_ANNOTATION}`);
    console.error(
      '  so the file installs inside the daily maintenance freeze, and keep the file to DDL.'
    );
    console.error(
      '  Or split the live-table statement into its own window migration and leave the rest ordinary.'
    );
  }
  if (unknown.length > 0) {
    console.error(
      '[check-migration-live-table-locks] COULD NOT TELL: a statement of a blocking kind names a relation this check cannot resolve.'
    );
    unknown.forEach(report);
    console.error('');
    console.error('  This is not a pass. Either declare the daily window,');
    console.error(`      ${WINDOW_ANNOTATION}`);
    console.error(
      '  or state on one header line every relation those statements lock, schema-qualified:'
    );
    console.error(`      ${TARGETS_ANNOTATION} public.some_table, public.other_table`);
  }
  if (refused.length > 0) process.exit(EXIT_REFUSE);
  if (unknown.length > 0) process.exit(EXIT_COULD_NOT_TELL);
  const exempt = results.filter((r) => r.outcome === 'exempt').length;
  console.log(
    `[check-migration-live-table-locks] OK: ${results.length} ${scope} checked ` +
      `(${exempt} install in the daily window, ${skipped} recorded or superseded skipped); ` +
      'none takes a writer-blocking lock on a live table during play.'
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
