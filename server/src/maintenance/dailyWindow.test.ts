import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  DAILY_WINDOW,
  chicagoClock,
  LATE_PLO5_CARVE_OUT,
  NIGHTLY_35K_SATELLITE_CARVE_OUT,
  dailyWindowCarveOut,
  spinSngBoardsOpen,
  tournamentStartAllowed,
} from './dailyWindow.js';

const chicago = (iso: string) => new Date(iso); // ISO with explicit offset

describe('the engine daily window', () => {
  it('equals the database policy row', () => {
    const dir = path.resolve(__dirname, '../../../supabase/migrations');
    const f = fs
      .readdirSync(dir)
      .find((x) => x.endsWith('_daily_window_policy_and_tournament_hours.sql'));
    const sql = fs.readFileSync(path.join(dir, f!), 'utf8');
    expect(sql).toContain(`time_zone text NOT NULL DEFAULT '${DAILY_WINDOW.timeZone}'`);
    expect(sql).toContain(`spin_sng_stop time NOT NULL DEFAULT '${DAILY_WINDOW.spinSngStop}'`);
    expect(sql).toContain(`window_start time NOT NULL DEFAULT '${DAILY_WINDOW.windowStart}'`);
    expect(sql).toContain(`window_end time NOT NULL DEFAULT '${DAILY_WINDOW.windowEnd}'`);
    expect(sql).toContain(
      `first_tournament_start time NOT NULL DEFAULT '${DAILY_WINDOW.firstTournamentStart}'`
    );
    expect(sql).toContain(
      `last_tournament_start time NOT NULL DEFAULT '${DAILY_WINDOW.lastTournamentStart}'`
    );
  });
  it('reads the Chicago wall clock in winter and summer', () => {
    expect(chicagoClock(chicago('2026-11-04T03:00:00-06:00'))).toBe('03:00');
    expect(chicagoClock(chicago('2026-07-01T03:00:00-05:00'))).toBe('03:00');
  });
  it('closes Spin and Sit & Go boards from 3:00 AM to 6:00 AM only', () => {
    expect(spinSngBoardsOpen(chicago('2026-11-04T02:59:00-06:00'))).toBe(true);
    expect(spinSngBoardsOpen(chicago('2026-11-04T03:00:00-06:00'))).toBe(false);
    expect(spinSngBoardsOpen(chicago('2026-11-04T05:59:00-06:00'))).toBe(false);
    expect(spinSngBoardsOpen(chicago('2026-11-04T06:00:00-06:00'))).toBe(true);
    expect(spinSngBoardsOpen(chicago('2026-07-01T04:30:00-05:00'))).toBe(false);
  });
  it('lets a tournament start from 6:00 AM to 11:00 PM Chicago only', () => {
    expect(tournamentStartAllowed(chicago('2026-11-04T05:59:00-06:00'))).toBe(false);
    expect(tournamentStartAllowed(chicago('2026-11-04T06:00:00-06:00'))).toBe(true);
    expect(tournamentStartAllowed(chicago('2026-11-04T23:00:00-06:00'))).toBe(true);
    expect(tournamentStartAllowed(chicago('2026-11-04T23:01:00-06:00'))).toBe(false);
    expect(tournamentStartAllowed(chicago('2026-11-05T02:00:00-06:00'))).toBe(false);
    // 10:30 UTC is 4:30 AM in winter and 5:30 AM in summer: closed in both.
    expect(tournamentStartAllowed(new Date('2026-01-15T10:30:00Z'))).toBe(false);
    expect(tournamentStartAllowed(new Date('2026-07-15T10:30:00Z'))).toBe(false);
    expect(tournamentStartAllowed(new Date('2026-07-15T11:30:00Z'))).toBe(true);
  });
  it('carves out only the Midway Union 12:30 AM Midnight Free Buy (owner 2026-11-04)', () => {
    const at = chicago('2026-11-05T00:30:00-06:00');
    const midway = 'fade0000-0000-0000-0000-000000000001';
    expect(tournamentStartAllowed(at)).toBe(false);
    expect(
      dailyWindowCarveOut({ clubId: midway, unionId: midway, name: 'Midnight Free Buy (NLH)' }, at)
    ).toBe(true);
    expect(
      dailyWindowCarveOut(
        { clubId: midway, unionId: midway, name: 'Midnight Free Buy (NLH)' },
        chicago('2026-07-05T00:30:00-05:00')
      )
    ).toBe(true);
    expect(
      dailyWindowCarveOut(
        { clubId: midway, unionId: midway, name: 'Midnight Free Buy (NLH)' },
        chicago('2026-11-05T00:31:00-06:00')
      )
    ).toBe(false);
    expect(
      dailyWindowCarveOut({ clubId: midway, unionId: midway, name: 'Midnight Bounty (NLH)' }, at)
    ).toBe(false);
    expect(
      dailyWindowCarveOut(
        {
          clubId: '002c2d27-9584-4e52-835a-bb2be148fc81',
          unionId: null,
          name: 'Midnight Free Buy (NLH)',
        },
        at
      )
    ).toBe(false);
  });
  it('lets the Midway 10 chip PLO5 rebuy start at 11:30 PM and no other time (owner 2027-01-02)', () => {
    const c = LATE_PLO5_CARVE_OUT;
    const event = { clubId: c.unionId, unionId: c.unionId, name: c.name };
    for (const iso of ['2027-01-02T23:30:00-06:00', '2027-07-02T23:30:00-05:00']) {
      expect(tournamentStartAllowed(chicago(iso)), iso).toBe(false);
      expect(dailyWindowCarveOut(event, chicago(iso)), iso).toBe(true);
    }
    const at = chicago('2027-01-02T23:30:00-06:00');
    expect(dailyWindowCarveOut(event, chicago('2027-01-02T23:45:00-06:00'))).toBe(false);
    expect(dailyWindowCarveOut(event, chicago('2027-01-03T04:30:00-06:00'))).toBe(false);
    expect(dailyWindowCarveOut({ ...event, name: 'Five-Card Last Chance' }, at)).toBe(false);
    expect(
      dailyWindowCarveOut(
        { clubId: '002c2d27-9584-4e52-835a-bb2be148fc81', unionId: null, name: c.name },
        at
      )
    ).toBe(false);
    // The database exception names the same event and start.
    const sql = fs.readFileSync(
      path.resolve(
        __dirname,
        '../../../supabase/migrations/20270102172737_midway_runs_a_10_chip_plo5_rebuy_at_1130_pm.sql'
      ),
      'utf8'
    );
    expect(sql).toContain(`p_name='${c.name}' AND p_local_start='${c.start}'::time`);
  });
  it('lets the Midway Nightly 35K Satellite 5 start after 11:00 PM up to 1:30 AM, and never in the close (owner 2026-12-17)', () => {
    const midway = 'fade0000-0000-0000-0000-000000000001';
    const sat = { clubId: midway, unionId: midway, name: 'Nightly 35K Satellite 5' };
    expect(NIGHTLY_35K_SATELLITE_CARVE_OUT).toEqual({
      unionId: midway,
      name: 'Nightly 35K Satellite 5',
      after: '23:00',
      lastStart: '01:30',
    });
    // Its two overnight starts, winter and summer.
    for (const iso of [
      '2026-12-17T23:45:00-06:00',
      '2026-12-18T01:15:00-06:00',
      '2026-07-05T23:45:00-05:00',
      '2026-07-06T01:15:00-05:00',
    ]) {
      expect(tournamentStartAllowed(chicago(iso)), iso).toBe(false);
      expect(dailyWindowCarveOut(sat, chicago(iso)), iso).toBe(true);
    }
    // The bounds: 1:30 in, 1:31 out; 23:00 is the ordinary last start already.
    expect(dailyWindowCarveOut(sat, chicago('2026-12-18T01:30:00-06:00'))).toBe(true);
    expect(dailyWindowCarveOut(sat, chicago('2026-12-18T01:31:00-06:00'))).toBe(false);
    // Never inside the close or the stretch before it.
    for (const iso of [
      '2026-12-18T03:45:00-06:00',
      '2026-12-18T04:30:00-06:00',
      '2026-12-18T05:45:00-06:00',
    ])
      expect(dailyWindowCarveOut(sat, chicago(iso)), iso).toBe(false);
    // The engine and the database carve-out hold the same bounds.
    const dir = path.resolve(__dirname, '../../../supabase/migrations');
    const night = fs.readFileSync(
      path.join(dir, '20261218012505_nightly_35k_satellites_run_into_the_night.sql'),
      'utf8'
    );
    const c = NIGHTLY_35K_SATELLITE_CARVE_OUT;
    expect(night).toContain(`p_name='${c.name}'`);
    expect(night).toContain(
      `p_local_start > '${c.after}'::time OR p_local_start <= '${c.lastStart}'::time`
    );
    expect(night).toContain(`p_union_id='${c.unionId}'::uuid`);
    // Only that event, only in the Midway Union.
    const at = chicago('2026-12-17T23:45:00-06:00');
    expect(dailyWindowCarveOut({ ...sat, name: 'Sunday Deep Stack Satellite 30' }, at)).toBe(false);
    expect(dailyWindowCarveOut({ ...sat, name: 'Satellite Into Nightly 35K (NLH)' }, at)).toBe(
      false
    );
    expect(
      dailyWindowCarveOut(
        { clubId: '002c2d27-9584-4e52-835a-bb2be148fc81', unionId: null, name: sat.name },
        at
      )
    ).toBe(false);
  });
});
