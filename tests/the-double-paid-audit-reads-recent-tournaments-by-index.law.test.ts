/**
 * THE DOUBLE-PAID AUDIT READS RECENT TOURNAMENTS BY INDEX (2026-12-17).
 *
 * The engine's reconciler pass calls fn_tournament_double_paid_obligations(24)
 * every hour. As LANGUAGE sql with SECURITY DEFINER and SET it was never
 * inlined, so its body was planned with the hours unknown and became a
 * parallel hash join over all of wallet_credit_idempotency (1.2 GB with
 * indexes), tournament_payouts and tournaments (1.57 GB): the "1.2 GB wallet
 * table read start to finish a few times an hour" of the 2XL investigation.
 * Migration 20261217193633 gives tournaments an ended_at index and makes the
 * function plpgsql with plan_cache_mode = force_custom_plan, same query.
 *
 * This law keeps: the index (built concurrently, never dropped later), the
 * newest definition on custom plans with its window still on ended_at, and the
 * native proof that the answer is unchanged and no table is read in full.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { splitConcurrentPreamble } from '../scripts/ci/migration-concurrent-preamble.mjs';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const ALL = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const NAME = ALL.find((f) =>
  f.endsWith('_the_double_paid_audit_reads_recent_tournaments_by_index.sql')
);
if (!NAME) throw new Error('the double-paid audit index migration is missing');
const raw = (file: string): string => readFileSync(join(MIGRATIONS, file), 'utf8');
const code = (file: string): string =>
  raw(file)
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('--'))
    .join('\n');

const FN = 'public.fn_tournament_double_paid_obligations(';

describe('the double-paid audit reads recent tournaments by index', () => {
  it('builds idx_tournaments_ended_at concurrently before the transaction', () => {
    const sql = raw(NAME);
    const split = splitConcurrentPreamble(sql) as {
      ok: boolean;
      reason?: string;
      indexes?: Array<{ name: string }>;
    };
    expect(split.ok, split.reason).toBe(true);
    expect((split.indexes ?? []).map((i) => i.name)).toEqual(['idx_tournaments_ended_at']);
    expect(code(NAME)).toMatch(
      /CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournaments_ended_at\s+ON public\.tournaments \(ended_at\);/
    );
  });

  it('replaces only the body measured on production, and its own on a rerun', () => {
    const sql = code(NAME);
    expect(sql).toContain("'b4ac29d18cf384d6a6094c8c3bdda09a'");
    expect(sql).toContain("'05e0b920c70daedd7fbc44687faad948'");
    expect(sql).toMatch(/RAISE EXCEPTION 'idx_tournaments_ended_at is missing or invalid'/);
  });

  it('no later migration drops the index', () => {
    for (const f of ALL.filter((x) => x > NAME)) {
      expect(code(f), f).not.toMatch(/DROP\s+INDEX[^;]*\bidx_tournaments_ended_at\b/i);
    }
  });

  it('the newest definition plans every call with its own hours', () => {
    const defining = ALL.filter((f) => code(f).includes(`CREATE OR REPLACE FUNCTION ${FN}`));
    const newest = defining[defining.length - 1];
    expect(newest >= NAME, `newest definition is ${newest}`).toBe(true);
    const sql = code(newest);
    const body = sql.slice(sql.lastIndexOf(`CREATE OR REPLACE FUNCTION ${FN}`));
    const head = body.slice(0, body.indexOf('$function$'));
    // A LANGUAGE sql function with SET is never inlined and is planned with
    // the hours unknown: the full-table hash join this migration removed.
    expect(head).toMatch(/LANGUAGE plpgsql/);
    expect(head).toMatch(/SET plan_cache_mode TO 'force_custom_plan'/);
    expect(head).toMatch(/SECURITY DEFINER/);
    expect(head).toMatch(/SET search_path TO 'public', 'pg_temp'/);
    expect(body).toMatch(/t\.ended_at > now\(\) - make_interval\(hours => GREATEST\(COALESCE\(p_hours, 24\), 1\)\)/);
    expect(body).toMatch(/w\.key = p\.idempotency_key/);
    expect(body).toMatch(/ORDER BY 8 DESC/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.fn_tournament_double_paid_obligations\(integer\) TO service_role;/);
  });

  it('keeps the native proof of the same answer and zero full reads', () => {
    const proof = join(ROOT, 'tests', 'unit', 'theDoublePaidAuditReadsRecentTournamentsByIndex.pg.test.ts');
    expect(existsSync(proof)).toBe(true);
    const t = readFileSync(proof, 'utf8');
    expect(t).toContain("toBe(baseline[h])");
    expect(t).toContain("sequential scans by the new body`).toBe(0)");
    for (const h of ["'NULL'", "'0'", "'1'", "'24'", "'72'", "'100000'"]) expect(t).toContain(h);
  });

  it('the engine still runs the audit with a 24 hour window', () => {
    const gs = readFileSync(join(ROOT, 'server', 'src', 'GameServer.ts'), 'utf8');
    expect(gs).toContain('await auditDoublePaidObligations(24);');
  });
});
