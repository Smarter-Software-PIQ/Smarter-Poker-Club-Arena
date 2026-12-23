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
import { join } from 'node:path';
import {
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

  it('all current migrations pass checkMigrationsDir', () => {
    const { checkedCount, violations } = checkMigrationsDir(MIGRATIONS_DIR);
    expect(checkedCount).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });
});
