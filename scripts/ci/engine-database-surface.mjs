#!/usr/bin/env node
/**
 * WHAT THE POKER ENGINE USES IN THE DATABASE (2026-12-27, owner order).
 *
 * Dan: the three hours are "ONLY FOR THE ENGINE CUT OVER ... REMOVE THE RESTRICTIONS FOR
 * NORMAL CLUB ARENA MERGES THAT DO NOT TOUCH THE POKER ENGINE". Until then a database change
 * waited unless its names were on a list of harmless ones, so 234 of 316 waited. Now it waits
 * only when it changes something on THIS list.
 *
 * The list is read from the code: every table, view and function of the database that
 * `server/src` names, and every function a trigger runs while a hand or a seat is saved.
 *
 * 2026-12-28: it used to add the triggers of every table of play, club_members and the chip
 * ledger too: 269 names the engine never calls. A welcome-chips change (#14916) waited for
 * 1:10 PM because fn_ca_signup_bonus_on_member runs when a player joins a club. Such a function
 * changes for everyone the moment it is installed, whichever engine is serving.
 *
 *   node scripts/ci/engine-database-surface.mjs --write   after the engine starts using a new name
 *   node scripts/ci/engine-database-surface.mjs           exit 1 and the missing names, if any
 *
 * tests/non-engine-migrations-skip-engine-cutover-wait.law.test.ts runs the check on every change.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = join(dirname(fileURLToPath(import.meta.url)), 'engine-database-surface.json');
const NAME = '(?:"?(?:public|smarter_private)"?\\.)?"?([a-z_][a-z0-9_]*)"?';
/** Tables a hand, a seat or an event lives in. What a trigger does there is the engine's business. */
export const TABLE_OF_PLAY =
  /^(?:hands?|hand_.+|tables|table_.+|tournaments?|tournament_.+|cash_.+|lightning_.+|f06_.+|engine_.+|chip_ledger|club_members)$/;

/** Written while a hand is dealt or a player sits. Only their triggers count as the engine's. */
export const HAND_OR_SEAT =
  /^(?:hands?|hand_.+|table_seats|table_hole_cards|lightning_.+|f06_.+|engine_.+)$/;

function sources(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== '__tests__') sources(path, out);
    } else if (
      /\.(?:ts|js|mjs|cjs|sql|json)$/.test(entry.name) &&
      !/\.(?:test|spec)\./.test(entry.name)
    )
      out.push(path);
  }
  return out;
}

/** The names `server/src` uses, found from the code as it is now. */
export function readSurface(root) {
  const words = new Set();
  const called = new Set();
  for (const path of sources(join(root, 'server/src'))) {
    const code = readFileSync(path, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const [word] of code.matchAll(/[A-Za-z_]\w*/g)) words.add(word.toLowerCase());
    for (const [, name] of code.matchAll(/\.(?:from|rpc)\(\s*['"`]([A-Za-z_]\w*)['"`]/g))
      if (name.length > 3) called.add(name.toLowerCase());
  }
  const objects = new Set();
  const triggers = new Map();
  const migrations = join(root, 'supabase/migrations');
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql'))) {
    const sql = readFileSync(join(migrations, file), 'utf8').replace(/--[^\n]*/g, '');
    const made = new RegExp(
      `\\bCREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:UNLOGGED\\s+)?(?:MATERIALIZED\\s+)?(?:TABLE|VIEW|FUNCTION|PROCEDURE)\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${NAME}\\s*(?:\\(|AS\\b)`,
      'gi'
    );
    for (const [, name] of sql.matchAll(made)) objects.add(name.toLowerCase());
    const fired = new RegExp(
      `\\bCREATE\\s+(?:OR\\s+REPLACE\\s+)?(?:CONSTRAINT\\s+)?TRIGGER\\s+"?\\w+"?[^;]*?\\bON\\s+${NAME}[^;]*?\\bEXECUTE\\s+(?:FUNCTION|PROCEDURE)\\s+${NAME}`,
      'gi'
    );
    for (const [, table, runs] of sql.matchAll(fired)) {
      const key = table.toLowerCase();
      triggers.set(key, (triggers.get(key) ?? new Set()).add(runs.toLowerCase()));
    }
  }
  const surface = new Set(called);
  for (const name of objects) if (name.length > 3 && words.has(name)) surface.add(name);
  for (const [table, runs] of triggers)
    if (surface.has(table) && HAND_OR_SEAT.test(table)) for (const name of runs) surface.add(name);
  // The functions an engine release compares between its certified copy and production.
  const evidence = readFileSync(join(root, 'server/standby/schema-evidence.py'), 'utf8');
  for (const [, name] of /SIGNATURES\s*=\s*\(([\s\S]*?)\n\)/
    .exec(evidence)[1]
    .matchAll(/(?:public|smarter_private)\.(\w+)\(/g))
    surface.add(name.toLowerCase());
  return [...surface].sort();
}

/** The recorded list, or null when it cannot be read (then nothing new is let through). */
export function recordedSurface(file = FILE) {
  try {
    const { names } = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(names) && names.length > 500 ? new Set(names) : null;
  } catch {
    return null;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const now = readSurface(process.cwd());
  if (process.argv.includes('--write')) {
    writeFileSync(FILE, `${JSON.stringify({ names: now }, null, 1)}\n`);
    console.log(`${now.length} names written`);
  } else {
    const recorded = recordedSurface() ?? new Set();
    const missing = now.filter((name) => !recorded.has(name));
    if (missing.length) {
      console.error(
        `The engine uses database names that are not recorded: ${missing.join(', ')}\nRun: node scripts/ci/engine-database-surface.mjs --write`
      );
      process.exitCode = 1;
    }
  }
}
