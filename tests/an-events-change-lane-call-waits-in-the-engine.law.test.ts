/**
 * LAW: EVERY CALL THAT TAKES AN EVENT'S CHANGE LANE WAITS FOR IT IN THE ENGINE
 * (2026-12-18).
 *
 * In Postgres one event's purchases, seat moves, busts, bounty calls, entry
 * close, break steps, late seats and finishes all take the same key,
 * `ca:tournament-rebuy-lane:v1:<event>`, exclusively, so the database runs them
 * one at a time. Until 2026-12-18 only `process_tournament_rebuy` waited for
 * that lane in the engine (EVENT_DB_SERIALIZED_REBUY_RPCS); every other caller
 * went straight to the database and waited there, holding a pool connection
 * and an open transaction. On 2026-12-17 the Nightly 35K waited 845 s for the
 * lane and 959 s for its terminal key between 7 and 10 PM Chicago (261 s and
 * 260 s the night before), and its fold hands over budget went from 364 to 1,294.
 *
 * Pinned here, from the repository alone:
 *   1. the lane's callers are derived from the latest definition of every
 *      function: the schema snapshot (supabase/bootstrap/pokeriq-20261203.sql,
 *      the production catalog of 2026-12-03, which also holds what migrations
 *      rewrote in place) with every later migration's definitions laid over
 *      it; each function whose body names the lane key is a caller, and so is
 *      each function that calls a caller, transitively;
 *   2. every one of them that the engine calls by name is in
 *      EVENT_DB_SERIALIZED_REBUY_RPCS, so a new lane caller cannot reach the
 *      database unbounded again;
 *   3. every name in that set still reaches the lane (nothing listed by habit).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVENT_DB_SERIALIZED_REBUY_RPCS } from '../server/src/services/supabase/eventDatabaseBulkhead';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const SNAPSHOT = join(ROOT, 'supabase', 'bootstrap', 'pokeriq-20261203.sql');
/** Migrations at or after the snapshot's capture day are laid over it. */
const SNAPSHOT_DAY = '20261203';
const ENGINE = join(ROOT, 'server', 'src');
const LANE_KEY = 'tournament-rebuy-lane';

const DEFINITION =
  /create\s+(?:or\s+replace\s+)?function\s+(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?\s*\(/gi;

/** The body of the function whose header starts at `from`: its first dollar-quoted block. */
function bodyAfter(sql: string, from: number): string | null {
  const open = /\$([a-z_0-9]*)\$/gi;
  open.lastIndex = from;
  const tag = open.exec(sql);
  if (!tag) return null;
  const close = sql.indexOf(tag[0], tag.index + tag[0].length);
  if (close < 0) return null;
  return sql.slice(tag.index + tag[0].length, close);
}

/** Every definition in one SQL text, in order (line comments out, so prose never counts). */
function layDefinitions(raw: string, into: Map<string, string>): void {
  const sql = raw.replace(/--[^\n]*/g, '');
  // A dropped overload is not this name's end: the latest definition stands.
  for (const m of sql.matchAll(DEFINITION)) {
    const body = bodyAfter(sql, m.index! + m[0].length);
    if (body !== null) into.set(m[1].toLowerCase(), body);
  }
}

function latestDefinitions(): Map<string, string> {
  const latest = new Map<string, string>();
  layDefinitions(readFileSync(SNAPSHOT, 'utf8'), latest);
  const files = readdirSync(MIGRATIONS)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f.slice(0, 8) >= SNAPSHOT_DAY)
    .sort();
  for (const file of files) {
    const raw = readFileSync(join(MIGRATIONS, file), 'utf8');
    if (/^--\s*SUPERSEDED BY\s+\d{14}/m.test(raw)) continue;
    layDefinitions(raw, latest);
  }
  return latest;
}

function laneFunctions(defs: Map<string, string>): Set<string> {
  const lane = new Set<string>();
  for (const [name, body] of defs) if (body.includes(LANE_KEY)) lane.add(name);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [name, body] of defs) {
      if (lane.has(name)) continue;
      for (const callee of lane) {
        if (new RegExp(`\\b${callee}\\s*\\(`, 'i').test(body)) {
          lane.add(name);
          grew = true;
          break;
        }
      }
    }
  }
  return lane;
}

function engineSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === 'node_modules' || entry === '__tests__') continue;
      engineSources(path, out);
    } else if (/\.ts$/.test(entry) && !/\.(test|spec)\.ts$/.test(entry) && !/\.d\.ts$/.test(entry)) {
      out.push(path);
    }
  }
  return out;
}

/** Quoted string literals of the engine's code, comments removed. */
function engineLiterals(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const file of engineSources(ENGINE)) {
    const code = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    if (!code.includes('rpc')) continue;
    for (const m of code.matchAll(/['"]([a-z_][a-z0-9_]*)['"]/g)) {
      const list = found.get(m[1]) ?? [];
      list.push(file.slice(ROOT.length + 1));
      found.set(m[1], list);
    }
  }
  return found;
}

describe("an event's change lane", () => {
  const defs = latestDefinitions();
  const lane = laneFunctions(defs);

  it('is found in the migrations, with the callers this law was written against', () => {
    for (const name of [
      'fn_ca_share_tournament_lane_for_rebuy',
      'fn_ca_share_tournament_lane_for_tables',
      'process_tournament_rebuy',
      'fn_move_tournament_player',
      'fn_eliminate_tournament_player_atomic',
      'fn_f06_begin_break',
    ]) {
      expect(lane.has(name), name).toBe(true);
    }
    expect(lane.has('fn_f06_begin_hand')).toBe(false);
  });

  it('is waited for in the engine by every engine call that takes it', () => {
    const literals = engineLiterals();
    const unbounded = [...lane]
      .filter((name) => literals.has(name) && !EVENT_DB_SERIALIZED_REBUY_RPCS.has(name))
      .map((name) => `${name} (${[...new Set(literals.get(name))].join(', ')})`);
    expect(unbounded, 'engine calls that take the change lane but do not wait for it').toEqual([]);
  });

  it('lists nothing that no longer takes it', () => {
    const stale = [...EVENT_DB_SERIALIZED_REBUY_RPCS].filter((name) => !lane.has(name));
    expect(stale, 'listed as change-lane calls but no longer reach the lane').toEqual([]);
  });
});
