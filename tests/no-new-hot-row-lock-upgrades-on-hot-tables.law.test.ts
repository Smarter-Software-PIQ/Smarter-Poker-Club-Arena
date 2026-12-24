/**
 * LAW: no new migration (>= 20261222000000) acquires an unannotated FOR UPDATE or FOR SHARE
 * lock on the hot dealing/settlement tables (public.tables, public.table_seats, public.profiles).
 *
 * PR #13798 traced a 7.217 s hand-history stall to a nested lock upgrade on hot rows.
 * Readers and hand commits take FOR KEY SHARE; shared-lane writers (rebuys, top-ups,
 * bounties, moves) take FOR NO KEY UPDATE. Any genuine lifecycle transition that requires
 * an exclusive lock must carry `-- @lifecycle-exclusive-lock: <reason>`.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLUBS_HOT_ROW_LOCK_CHECKED_FROM,
  EXTENDED_HOT_ROW_LOCK_CHECKED_FROM,
  EXTENDED_HOT_TABLES,
  checkMigrationsDir,
  findHotRowLockViolations,
  isExtendedHotRowLockChecked,
} from '../scripts/ci/check-migration-hot-row-locks.mjs';

const MIGRATIONS_DIR = join(__dirname, '..', 'supabase', 'migrations');

describe('no new hot-row lock upgrades on public.tables, table_seats, or profiles', () => {
  it('allows FOR KEY SHARE and FOR NO KEY UPDATE on hot tables', () => {
    const sql = `
      CREATE OR REPLACE FUNCTION public.fn_clean_hot_locks(p_tid uuid, p_uid uuid)
      RETURNS void LANGUAGE plpgsql AS $fn$
      BEGIN
        PERFORM 1 FROM public.tables tb WHERE tb.id = p_tid FOR KEY SHARE;
        PERFORM 1 FROM public.table_seats ts WHERE ts.table_id = p_tid FOR NO KEY UPDATE;
        PERFORM 1 FROM public.profiles p WHERE p.id = p_uid FOR NO KEY UPDATE;
      END;
      $fn$;
    `;
    expect(findHotRowLockViolations(sql, '20261222120000_clean.sql', EXTENDED_HOT_TABLES)).toEqual(
      []
    );
  });

  it('rejects unannotated FOR UPDATE / FOR SHARE on tables, table_seats, and profiles', () => {
    const sql = [
      'CREATE OR REPLACE FUNCTION public.fn_bad_hot_locks(p_tid uuid, p_uid uuid)',
      'RETURNS void LANGUAGE plpgsql AS $fn$',
      'BEGIN',
      '  PERFORM 1 FROM public.tables tb WHERE tb.id = p_tid FOR UPDATE;',
      '  PERFORM 1 FROM public.table_seats ts WHERE ts.table_id = p_tid FOR SHARE;',
      '  SELECT id FROM public.profiles p WHERE p.id = p_uid FOR UPDATE OF p;',
      'END;',
      '$fn$;',
    ].join('\n');

    const violations = findHotRowLockViolations(
      sql,
      'supabase/migrations/20261222120000_bad.sql',
      EXTENDED_HOT_TABLES
    );
    expect(violations).toEqual([
      {
        file: 'supabase/migrations/20261222120000_bad.sql',
        line: 4,
        table: 'tables',
        lockMode: 'FOR UPDATE',
        snippet: 'PERFORM 1 FROM public.tables tb WHERE tb.id = p_tid FOR UPDATE;',
      },
      {
        file: 'supabase/migrations/20261222120000_bad.sql',
        line: 5,
        table: 'table_seats',
        lockMode: 'FOR SHARE',
        snippet: 'PERFORM 1 FROM public.table_seats ts WHERE ts.table_id = p_tid FOR SHARE;',
      },
      {
        file: 'supabase/migrations/20261222120000_bad.sql',
        line: 6,
        table: 'profiles',
        lockMode: 'FOR UPDATE',
        snippet: 'SELECT id FROM public.profiles p WHERE p.id = p_uid FOR UPDATE OF p;',
      },
    ]);
  });

  it('allows annotated exclusive locks and respects OF <alias> scoping', () => {
    const sql = [
      '-- @lifecycle-exclusive-lock: table teardown requires exclusive table lock',
      'SELECT tb.id FROM public.tables tb WHERE tb.id = p_tid FOR UPDATE;',
      'SELECT w.id FROM public.wallets w JOIN public.profiles p ON p.id = w.user_id FOR UPDATE OF w;',
    ].join('\n');

    expect(findHotRowLockViolations(sql, '20261222120000_ok.sql', EXTENDED_HOT_TABLES)).toEqual([]);
  });

  it('only enforces extended hot tables for migrations >= 20261222000000', () => {
    expect(EXTENDED_HOT_ROW_LOCK_CHECKED_FROM).toBe('20261222000000');
    expect(isExtendedHotRowLockChecked('20261221235959_prior.sql')).toBe(false);
    expect(isExtendedHotRowLockChecked('20261222000000_new.sql')).toBe(true);
  });

  /*
   * 2026-12-24 04:13Z: a one-off payment script took FOR UPDATE on club rows.
   * Every hand save in those clubs waited on it; two hands were refused as
   * deadlocks and their tables rebuilt (alerts 463471 to 463476).
   */
  it('refuses FOR UPDATE on a club row, inside a DO block too, from 20261224000000', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hot-row-'));
    const script = (lock: string) =>
      [
        'DO $settle$',
        'BEGIN',
        `  PERFORM 1 FROM public.clubs WHERE id = v_club ${lock};`,
        'END $settle$;',
      ].join('\n');
    try {
      writeFileSync(join(dir, '20261223235959_before.sql'), script('FOR UPDATE'));
      writeFileSync(join(dir, '20261224000000_payment.sql'), script('FOR UPDATE'));
      writeFileSync(join(dir, '20261224000001_payment.sql'), script('FOR NO KEY UPDATE'));
      expect(CLUBS_HOT_ROW_LOCK_CHECKED_FROM).toBe('20261224000000');
      expect(checkMigrationsDir(dir).violations).toEqual([
        {
          file: 'supabase/migrations/20261224000000_payment.sql',
          line: 3,
          table: 'clubs',
          lockMode: 'FOR UPDATE',
          snippet: 'PERFORM 1 FROM public.clubs WHERE id = v_club FOR UPDATE;',
        },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('all current migrations pass checkMigrationsDir', () => {
    const { checkedCount, violations } = checkMigrationsDir(MIGRATIONS_DIR);
    expect(checkedCount).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });
});
