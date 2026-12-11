#!/usr/bin/env node
// A MIGRATION CANNOT OPEN THE DATABASE TO A BROWSER BY ACCIDENT (2026-12-10).
//
// The Supabase security advisor reads the live database, and pull request CI
// has no database. This reads the SQL a pull request adds and refuses the
// three shapes the advisor would flag after install, before they install:
//
//   1. definer-without-search-path: CREATE FUNCTION / PROCEDURE ... SECURITY
//      DEFINER with no SET search_path. An owner-rights routine that resolves
//      names through the CALLER's path can be handed the caller's own objects
//      (advisor: function_search_path_mutable on a definer).
//   2. anon-table-grant: GRANT ... ON [TABLE] / ON ALL TABLES IN SCHEMA /
//      ALTER DEFAULT PRIVILEGES ... ON TABLES ... TO anon (or PUBLIC, which
//      includes anon). The anon key ships in every browser bundle; a table
//      grant to it is a grant to the internet, with only RLS standing between.
//   3. table-without-rls: CREATE TABLE in public (an unqualified name is
//      public) with no ALTER TABLE ... ENABLE ROW LEVEL SECURITY in the same
//      file (advisor: rls_disabled_in_public). PostgREST exposes every public
//      table, so the creation migration is where RLS has to be switched on.
//
// A statement that is deliberate carries a reason on one of its lines:
//     -- security-ok: <why this is safe>
// The reason is the point: GRANT SELECT ... TO anon on a table of blind
// structures is fine, on a table of payouts it is a breach, and only the
// author knows which. A bare marker without a reason is not accepted.
//
// The same file, byte for byte, lives in World Hub and Club Arena (the two
// repositories that hold migrations for the shared database).
//
// CLI: node scripts/ci/migration-security-lint.mjs [BASE]   (default origin/main)
//      lints supabase/migrations/*.sql added or modified in BASE...HEAD.
//      Exit 0 clean, 1 findings, 3 could not tell.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ESCAPE = /--\s*(?:security|public)-ok:\s*\S/i;

/**
 * Blank out comments, string literals and routine bodies, keeping every
 * offset and newline, so statement boundaries in the mask are boundaries in
 * the source. DO block bodies are top-level code and are masked recursively
 * rather than blanked.
 */
export function maskSql(sql) {
  const out = sql.split('');
  const blank = (from, to) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  let i = 0;
  let lastSemi = -1;
  while (i < sql.length) {
    if (sql.startsWith('--', i)) {
      const end = sql.indexOf('\n', i);
      const stop = end < 0 ? sql.length : end;
      blank(i, stop);
      i = stop;
    } else if (sql.startsWith('/*', i)) {
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth) {
        if (sql.startsWith('/*', j)) {
          depth++;
          j += 2;
        } else if (sql.startsWith('*/', j)) {
          depth--;
          j += 2;
        } else j++;
      }
      blank(i, j);
      i = j;
    } else if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j++] === "'") break;
      }
      blank(i, j);
      i = j;
    } else if (sql[i] === '$' && /^\$(?:[A-Za-z_]\w*)?\$/.test(sql.slice(i, i + 64))) {
      const tag = sql.slice(i).match(/^\$(?:[A-Za-z_]\w*)?\$/)[0];
      const close = sql.indexOf(tag, i + tag.length);
      const end = close < 0 ? sql.length : close + tag.length;
      const prefix = out.slice(lastSemi + 1, i).join('');
      blank(i, end);
      if (/^\s*DO\b/i.test(prefix)) {
        const inner = maskSql(sql.slice(i + tag.length, end - (close < 0 ? 0 : tag.length)));
        for (let k = 0; k < inner.length; k++) out[i + tag.length + k] = inner[k];
      }
      i = end;
    } else {
      if (sql[i] === ';') lastSemi = i;
      i++;
    }
  }
  return out.join('');
}

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][\w$]*)`;
const RELATION = String.raw`${IDENT}(?:\s*\.\s*${IDENT})?`;

function relationName(text) {
  const parts = text
    .match(/"(?:[^"]|"")+"|[A-Za-z_][\w$]*/g)
    .map((p) => (p.startsWith('"') ? p.slice(1, -1).replaceAll('""', '"') : p.toLowerCase()));
  return parts.length === 1 ? `public.${parts[0]}` : parts.join('.');
}

function lineOf(sql, offset) {
  let line = 1;
  for (let k = 0; k < offset && k < sql.length; k++) if (sql[k] === '\n') line++;
  return line;
}

/** Statements of the masked text, each with its raw text (comments included). */
function statements(sql, masked) {
  const list = [];
  let start = 0;
  for (let k = 0; k <= masked.length; k++) {
    if (k === masked.length || masked[k] === ';') {
      // The raw text runs to the end of the line holding the semicolon, so a
      // trailing `; -- security-ok: ...` belongs to its statement.
      const eol = sql.indexOf('\n', k);
      const rawEnd = eol < 0 ? sql.length : eol;
      // Inside a DO block a statement can follow plpgsql control words:
      // `DO $$ BEGIN GRANT ...`, `IF ... THEN CREATE TABLE ...`.
      const lead = /^\s*(?:DO\s+)?(?:(?:BEGIN|ELSE|LOOP|(?:IF|ELSIF)\b[\s\S]*?\bTHEN)\s+)*/i.exec(
        masked.slice(start, k)
      )[0].length;
      if (masked.slice(start + lead, k).trim()) {
        list.push({
          start: start + lead,
          text: masked.slice(start + lead, k),
          raw: sql.slice(start, rawEnd),
        });
      }
      start = k + 1;
    }
  }
  return list;
}

const NON_TABLE_OBJECT =
  /^\s*(?:FUNCTION|FUNCTIONS|PROCEDURE|PROCEDURES|ROUTINE|ROUTINES|SCHEMA|SEQUENCE|SEQUENCES|TYPE|TYPES|DOMAIN|DATABASE|LANGUAGE|LARGE\s+OBJECT|FOREIGN|TABLESPACE|PARAMETER|ALL\s+(?:FUNCTIONS|PROCEDURES|ROUTINES|SEQUENCES))\b/i;

function grantsToBrowser(roles) {
  return roles
    .split(',')
    .map((r) =>
      r
        .trim()
        .replaceAll('"', '')
        .toLowerCase()
        .replace(/\s+with\s+grant\s+option$/, '')
    )
    .some((r) => r === 'anon' || r === 'public');
}

/** Findings for one migration's SQL: [{ rule, line, detail }]. */
export function lintMigration(sql) {
  const masked = maskSql(sql);
  const findings = [];
  const add = (rule, stmt, detail) => {
    if (ESCAPE.test(stmt.raw)) return;
    const lead = stmt.text.length - stmt.text.trimStart().length;
    findings.push({ rule, line: lineOf(sql, stmt.start + lead), detail });
  };

  const rlsEnabled = new Set();
  for (const m of masked.matchAll(
    new RegExp(
      String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${RELATION})\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY`,
      'gi'
    )
  )) {
    rlsEnabled.add(relationName(m[1]));
  }

  for (const stmt of statements(sql, masked)) {
    const t = stmt.text;

    const routine = new RegExp(
      String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE)\s+(${RELATION})`,
      'i'
    ).exec(t);
    if (routine && /\bSECURITY\s+DEFINER\b/i.test(t) && !/\bSET\s+search_path\b/i.test(t)) {
      add(
        'definer-without-search-path',
        stmt,
        `${routine[1].toUpperCase()} ${relationName(routine[2])} is SECURITY DEFINER without SET search_path`
      );
    }
    const alter = new RegExp(
      String.raw`^\s*ALTER\s+(?:FUNCTION|PROCEDURE|ROUTINE)\s+(${RELATION})`,
      'i'
    ).exec(t);
    if (alter && /\bSECURITY\s+DEFINER\b/i.test(t) && !/\bSET\s+search_path\b/i.test(t)) {
      add(
        'definer-without-search-path',
        stmt,
        `ALTER ${relationName(alter[1])} makes it SECURITY DEFINER without SET search_path in the same statement`
      );
    }

    const grant =
      /^\s*(?:ALTER\s+DEFAULT\s+PRIVILEGES\b[\s\S]*?\s)?GRANT\s+([\s\S]+?)\s+ON\s+([\s\S]+?)\s+TO\s+([\s\S]+)$/i.exec(
        t
      );
    if (grant && !NON_TABLE_OBJECT.test(grant[2]) && grantsToBrowser(grant[3])) {
      const target = grant[2]
        .replace(/^\s*TABLE\s+/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      add(
        'anon-table-grant',
        stmt,
        `GRANT ${grant[1].replace(/\s+/g, ' ').trim()} ON ${target} to anon/PUBLIC`
      );
    }

    const table = new RegExp(
      String.raw`^\s*CREATE\s+(?:(GLOBAL\s+|LOCAL\s+)?(TEMP|TEMPORARY)\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${RELATION})`,
      'i'
    ).exec(t);
    if (table && !table[2]) {
      const name = relationName(table[3]);
      if (name.startsWith('public.') && !rlsEnabled.has(name)) {
        add(
          'table-without-rls',
          stmt,
          `${name} is created without ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY in this migration`
        );
      }
    }
  }
  return findings;
}

function changedMigrations(base) {
  const out = execFileSync(
    'git',
    ['diff', '--name-only', '--diff-filter=ACMR', `${base}...HEAD`, '--', 'supabase/migrations'],
    { encoding: 'utf8' }
  );
  return out
    .split('\n')
    .filter((p) => /^supabase\/migrations\/[^/]+\.sql$/.test(p))
    .sort();
}

function main(argv) {
  const base = argv[0] || process.env.MIGRATION_SECURITY_BASE || 'origin/main';
  let paths;
  try {
    paths = changedMigrations(base);
  } catch (error) {
    console.error(
      `[migration-security] UNKNOWN: cannot diff ${base}...HEAD (${error.message.split('\n')[0]})`
    );
    return 3;
  }
  let failures = 0;
  for (const path of paths) {
    for (const f of lintMigration(readFileSync(path, 'utf8'))) {
      console.error(`${path}:${f.line}  ${f.rule}  ${f.detail}`);
      failures++;
    }
  }
  console.log(`[migration-security] ${paths.length} changed migration(s), ${failures} finding(s).`);
  if (failures) {
    console.error(
      'Fix the statement (pin SET search_path, grant to authenticated or through a policy, enable RLS where the table is created),\n' +
        'or, if it is deliberate, end the statement with   -- security-ok: <why this is safe>'
    );
  }
  return failures ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
