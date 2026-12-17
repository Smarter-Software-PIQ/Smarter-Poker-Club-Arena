/**
 * A RESUMED MULTI-DAY EVENT SETTLES REAL FUNDED ENTRIES (owner item 6,
 * multi-day single-flight tournaments, 2026-12-17).
 *
 * Before the multi-day capability can leave 'planned', a two-day event must be
 * proved to settle real money after its day break: paid registrations into
 * escrow, the guarantee overlay at the entry close, the Day 1 bag, the resume,
 * the Day 2 table, the busts and the terminal payout, through production's own
 * triggers. That proof is the rehearsal verify query
 * scripts/dev/rehearsals/20261217213000_a_resumed_multi_day_event_settles_with_funded_entries.verify.sql,
 * run on a schema-only copy of production by scripts/dev/rehearse-migration.sh
 * (the manual door of window-migrations-install-before-merge.yml). Its first
 * runs found two real defects (#13544 the Day 2 table refused while BAGGED,
 * #13551 the guarantee overlay journaled twice).
 *
 * This law keeps the query's contract so it cannot quietly stop proving the
 * money: every real door stays in it, the fixtures stay named as fixtures, a
 * refused Day 2 table is a failure (not a silent stand-in), the end-to-end
 * figures are checked, and everything rolls back.
 * Registry: docs/laws.d/a-resumed-multi-day-event-settles-with-funded-entries.md
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const VERIFY = join(
  ROOT,
  'scripts/dev/rehearsals/20261217213000_a_resumed_multi_day_event_settles_with_funded_entries.verify.sql'
);
const RAW = existsSync(VERIFY) ? readFileSync(VERIFY, 'utf8') : '';
// The executable text, comments removed, so a door named only in a comment
// does not count.
const SQL = RAW.replace(/^\s*--.*$/gm, '');

describe('a resumed multi-day event settles real funded entries', () => {
  it('the rehearsal verify query exists and is one rolled-back block', () => {
    expect(RAW.length).toBeGreaterThan(0);
    expect(SQL).toMatch(/DO \$verify\$/);
    // The pass is an error, so every fixture and every write rolls back.
    expect(SQL).toContain("RAISE EXCEPTION 'VERIFY PASSED");
    expect(SQL).toContain("IF v_msg LIKE 'VERIFY %' THEN RAISE; END IF;");
  });

  it('drives every real door from registration to the terminal payout', () => {
    for (const door of [
      'fn_create_staged_tournament_request',
      'fn_register_for_tournament',
      'fn_register_horse_for_tournament',
      'claim_tournament_lease_v2',
      'fn_begin_tournament_launch_atomic',
      'fn_assign_tournament_player_seat_atomic',
      'fn_complete_tournament_launch_atomic',
      'fn_close_tournament_entry_window',
      'fn_begin_stage_end',
      'fn_bag_tournament_stage',
      'fn_reschedule_tournament_stage',
      'fn_begin_stage_resume',
      'fn_seat_stage_entitlement',
      'fn_complete_stage_resume',
      'fn_eliminate_tournament_player_atomic',
      'fn_complete_tournament_terminal',
    ]) {
      expect(SQL, door).toContain(`public.${door}(`);
    }
    // The engine's own Day 2 table insert, while the event is BAGGED.
    expect(SQL).toContain("'Verify Funded Two Day - Day 2 Table 1'");
  });

  it('keeps the engine commit boundaries between doors', () => {
    const boundaries =
      SQL.split('SET CONSTRAINTS ALL IMMEDIATE; SET CONSTRAINTS ALL DEFERRED;').length - 1;
    expect(boundaries).toBeGreaterThanOrEqual(10);
  });

  it('writes fixtures only in replica mode and puts the guard back after each', () => {
    const off = SQL.split('SET LOCAL session_replication_role = replica').length - 1;
    const on = SQL.split('SET LOCAL session_replication_role = origin').length - 1;
    expect(off).toBeGreaterThan(0);
    expect(on).toBe(off);
    expect(SQL).toContain('ENABLE ALWAYS TRIGGER aaa_ca_refuse_replica_money_write');
    // The club's canonical wallet, which the terminal fee settlement books.
    expect(SQL).toContain('INSERT INTO public.club_wallets (club_id)');
  });

  it('a bag and resume that move money, or a refused Day 2 table, fail the run', () => {
    expect(SQL).toContain('VERIFY FAILED bag and resume changed money');
    expect(SQL).toContain('day2_refused := v_msg;');
    expect(SQL).toMatch(/IF day2_refused IS NOT NULL THEN\s+problems := problems/);
  });

  it('checks the money end to end after the terminal settlement', () => {
    for (const check of [
      'the winner was paid',
      'players other than the winner were paid',
      'the six wallets went from',
      'the treasury went from',
      'escrow is not empty after settlement',
      'escrow paid out prize',
      'the club wallet booked',
    ]) {
      expect(SQL, check).toContain(check);
    }
    expect(SQL).toContain("RAISE EXCEPTION 'VERIFY FAILED at the money check");
  });

  it('turns the capability on only inside the rolled-back copy', () => {
    // The one capability write is the fixture row of the throwaway copy.
    const writes = SQL.match(/INSERT INTO public\.platform_capabilities/g) ?? [];
    expect(writes.length).toBe(1);
    expect(SQL).not.toMatch(/fn_set_capability_readiness/);
  });
});
