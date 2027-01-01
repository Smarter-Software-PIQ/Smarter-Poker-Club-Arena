/**
 * LAW: fn_spin_metrics EXCLUDES ACTIVE PRIVATE FRIEND-INVITE SPINS FROM open_boards (2027-01-01).
 *
 * Sibling of 20261231060810 (`fn_spin_fill_waits`) and 20270101170739 (`v_spin_unfilled_waits`):
 * a private Spin in `private_seat_first_matches` (`status <> 'closed'`) refuses
 * every Horse and uninvited player, so it is not a public open board waiting on
 * the Spin fleet and must never inflate `fn_spin_metrics.open_boards` into a
 * false `SpinFleetProducingNothing` alarm.
 *
 * Registry: docs/laws.d/tests-spin-metrics-open-boards-exclude-private-matches.md
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIGRATION = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20270101174559_spin_metrics_open_boards_exclude_private_matches.sql'
  ),
  'utf8'
);

describe('fn_spin_metrics open_boards excludes active private friend-invite Spins', () => {
  it('excludes non-closed private_seat_first_matches from the boards CTE of public.fn_spin_metrics(integer)', () => {
    expect(MIGRATION).toContain(
      '-- @replaces-md5: public.fn_spin_metrics(integer)=c3eec000c70e31cfcc3c38b8bac998fe'
    );
    expect(MIGRATION).toContain('select 1 from public.private_seat_first_matches m');
    expect(MIGRATION).toContain("where m.tournament_id = t.id and m.status <> 'closed'");
    expect(MIGRATION).toContain(
      'and not public.fn_ca_operator_floor_park_holds(t.club_id, t.union_id)'
    );
  });
});
