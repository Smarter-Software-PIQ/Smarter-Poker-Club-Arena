/**
 * AN EXISTS PROBE ON A LARGE TABLE NEVER ORS TWO KEYS.
 *
 * Incident 2026-12-17 ("Unintended Delay Between Hands", tournament
 * all_in_showdown, p95 +1,464 ms). After the 2026-12-13 move from 4XL to 2XL
 * the database has half the memory and its disk reads at most 150 MiB/s.
 * The certification cleanup (fn_ca_retire_welcome_certification_club, three
 * times an hour) asked
 *
 *     EXISTS(SELECT 1 FROM public.hand_history h
 *            WHERE h.tournament_id = ANY(..) OR h.table_id = ANY(..))
 *
 * Each column has its own index, but PostgreSQL plans an EXISTS that ORs two
 * different keys as a sequential scan that hopes to stop early. A fixture
 * that never dealt a hand never stops early, so every cleanup read all of
 * hand_history (57 GB) two or three times: 306 calls read 1.5 TB in four days,
 * 105-119 s each, and the hand commits, seat writes and Horse registrations
 * queued behind the disk (sampled live in DataFileRead). The same shape on
 * tournaments (club_id OR schedule_id) scanned 1.6 GB per call.
 *
 * Two EXISTS, one per key, use both indexes and answer the same question.
 * This law reads the newest definition of every function in the bootstrap
 * and the migrations and refuses an EXISTS probe on a large table whose WHERE
 * is an OR of two different columns with no indexed key ANDed in front.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const BOOTSTRAP_DIR = join(ROOT, 'supabase', 'bootstrap');

/** Tables over ~1.5 GB on production (2026-12-17), where a missed index is a disk event. */
export const LARGE_TABLES = [
  'hand_history',
  'hand_state_snapshots',
  'hand_atomic_commits',
  'hand_submissions',
  'ca_hand_facts',
  'cash_cluster_events',
  'chip_ledger',
  'chip_transactions',
  'bbj_contributions',
  'rake_records',
  'tournaments',
  'tournament_players',
  'tournament_payouts',
  'settlement_idempotency_keys',
  'accepted_hand_rosters',
];

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '');
}

/** name -> newest body, in file order (bootstrap first, then migrations by version). */
export function newestFunctionBodies(files: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const head = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+("?[\w]+"?\.)?"?([\w]+)"?\s*\(/gi;
  for (const file of files) {
    const sql = readFileSync(file, 'utf8');
    let m: RegExpExecArray | null;
    head.lastIndex = 0;
    while ((m = head.exec(sql))) {
      const rest = sql.slice(m.index);
      const as = /\bAS\s+(\$[\w]*\$)/i.exec(rest);
      if (!as) continue;
      const tag = as[1];
      const start = as.index + as[0].length;
      const end = rest.indexOf(tag, start);
      if (end < 0) continue;
      const schema = (m[1] || 'public.').replace(/"/g, '').replace(/\.$/, '');
      out.set(`${schema}.${m[2]}`, rest.slice(start, end));
    }
  }
  return out;
}

/** The WHERE text of an EXISTS(SELECT ... FROM <t> ... WHERE ...) up to its closing paren. */
function existsProbes(body: string): Array<{ table: string; where: string }> {
  const probes: Array<{ table: string; where: string }> = [];
  const code = stripComments(body).replace(/\s+/g, ' ');
  const re = new RegExp(
    `EXISTS ?\\( ?SELECT (?:1|\\*) FROM (?:public\\.)?(${LARGE_TABLES.join('|')})\\b(?: (?:AS )?(?!WHERE\\b)\\w+)? WHERE `,
    'gi'
  );
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    let depth = 1;
    let i = re.lastIndex;
    for (; i < code.length && depth > 0; i++) {
      if (code[i] === '(') depth++;
      else if (code[i] === ')') depth--;
    }
    probes.push({ table: m[1].toLowerCase(), where: code.slice(re.lastIndex, i - 1) });
  }
  return probes;
}

/** Split on a keyword at paren depth 0. */
function topLevel(where: string, word: 'AND' | 'OR'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let last = 0;
  const re = new RegExp(`\\b${word}\\b`, 'gi');
  for (let i = 0; i < where.length; i++) {
    const c = where[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0) {
      re.lastIndex = i;
      const m = re.exec(where);
      if (m && m.index === i && /\s/.test(where[i - 1] ?? ' ')) {
        parts.push(where.slice(last, i));
        last = i + word.length;
        i += word.length - 1;
      }
    }
  }
  parts.push(where.slice(last));
  return parts.map((p) => p.trim()).filter(Boolean);
}

const KEY = /^(?:\w+\.)?(\w+)\s*=\s*(?:ANY\s*\()?/i;

/** An OR of key tests on two different columns, with nothing ANDed beside it. */
export function orsTwoKeys(where: string): string[] | null {
  if (topLevel(where, 'AND').length !== 1) return null;
  let w = where.trim();
  while (w.startsWith('(') && w.endsWith(')')) w = w.slice(1, -1).trim();
  const ors = topLevel(w, 'OR');
  if (ors.length < 2) return null;
  const cols = ors.map((p) => KEY.exec(p)?.[1]?.toLowerCase());
  if (cols.some((c) => !c)) return null;
  return new Set(cols).size > 1 ? (cols as string[]) : null;
}

function sources(): string[] {
  const boot = existsSync(BOOTSTRAP_DIR)
    ? readdirSync(BOOTSTRAP_DIR)
        .filter((f) => f.endsWith('.sql'))
        .sort()
        .map((f) => join(BOOTSTRAP_DIR, f))
    : [];
  const migs = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => join(MIGRATIONS, f));
  return [...boot, ...migs];
}

describe('an EXISTS probe on a large table never ORs two keys', () => {
  it('recognises the shape that scanned hand_history and passes the split form', () => {
    expect(orsTwoKeys('h.tournament_id=ANY(v_t) OR h.table_id=ANY(v_x)')).toEqual([
      'tournament_id',
      'table_id',
    ]);
    expect(orsTwoKeys('tournament_id=t OR table_id=tab')).not.toBeNull();
    expect(orsTwoKeys('t.club_id=p_club_id OR t.schedule_id=ANY(v_s)')).not.toBeNull();
    expect(orsTwoKeys('h.tournament_id=ANY(v_t)')).toBeNull();
    expect(orsTwoKeys("h.state='reserved' AND (h.tournament_id=e OR h.table_id=t)")).toBeNull();
    expect(orsTwoKeys('h.id=p AND (h.has_human OR h.reported)')).toBeNull();
    expect(orsTwoKeys('a.table_id=x OR a.table_id=y')).toBeNull();
  });

  it('no newest function definition holds one', () => {
    const bodies = newestFunctionBodies(sources());
    expect(bodies.size).toBeGreaterThan(500);
    const offenders: string[] = [];
    for (const [name, body] of bodies) {
      for (const p of existsProbes(body)) {
        const cols = orsTwoKeys(p.where);
        if (cols) offenders.push(`${name}: EXISTS on ${p.table} ORs ${cols.join(' / ')}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
