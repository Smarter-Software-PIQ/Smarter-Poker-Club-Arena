import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const fromMock = vi.fn();

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (...args: unknown[]) => fromMock(...args),
  },
}));

import { readTournamentStandings } from '../../src/services/readTournamentStandings';
import { HEALTH_SQL, evaluateHealthGate } from '../../scripts/ops/db-perf-health-check.mjs';

const REPO_ROOT = resolve(__dirname, '../..');

function makeQueryFixture(
  responses: Array<{ data: unknown; error: unknown; count?: number | null }>
) {
  let callIndex = 0;
  fromMock.mockImplementation(() => {
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: () => builder,
      order: () => builder,
      limit: () => builder,
      gt: () => builder,
      in: () => builder,
      abortSignal: () => {
        const next = responses[Math.min(callIndex, responses.length - 1)];
        callIndex += 1;
        return Promise.resolve({ count: null, ...next });
      },
    };
    return builder;
  });
  return { getCalls: () => callIndex };
}

describe('Wave 7: tournament read transient timeout retry and stranded hand health watch', () => {
  beforeEach(() => {
    fromMock.mockReset();
  });

  it('retries readTournamentStandings once on SQLSTATE 57014 statement_timeout and succeeds', async () => {
    const fx = makeQueryFixture([
      {
        data: null,
        error: { code: '57014', message: 'canceling statement due to statement timeout' },
      },
      {
        data: [{ id: 'p-1', user_id: 'u-1', username: 'Alice', chips: 5000 }],
        error: null,
        count: 1,
      },
    ]);

    const res = await readTournamentStandings(
      't-1',
      'id, user_id, username, chips',
      false,
      undefined,
      {
        retryDelayMs: 0,
      }
    );

    expect(fx.getCalls()).toBe(2);
    expect(res.error).toBeNull();
    expect(res.data).toHaveLength(1);
    expect(res.count).toBe(1);
  });

  it('does NOT retry readTournamentStandings on non-timeout errors (e.g. 42501 permission denied)', async () => {
    const fx = makeQueryFixture([
      {
        data: null,
        error: { code: '42501', message: 'permission denied for view tournament_players_public' },
      },
    ]);

    const res = await readTournamentStandings('t-1', 'id, user_id', false, undefined, {
      retryDelayMs: 0,
    });

    expect(fx.getCalls()).toBe(1);
    expect(res.data).toBeNull();
    expect(res.error).toMatchObject({ code: '42501' });
  });

  it('stops after 1 retry if SQLSTATE 57014 persists', async () => {
    const fx = makeQueryFixture([
      {
        data: null,
        error: { code: '57014', message: 'canceling statement due to statement timeout' },
      },
      {
        data: null,
        error: { code: '57014', message: 'canceling statement due to statement timeout' },
      },
      { data: [{ id: 'p-1' }], error: null },
    ]);

    const res = await readTournamentStandings('t-1', 'id', false, undefined, {
      retryDelayMs: 0,
    });

    expect(fx.getCalls()).toBe(2);
    expect(res.data).toBeNull();
    expect(res.error).toMatchObject({ code: '57014' });
  });

  it('TournamentDetails.tsx retries getTournament once on isServerTerminatedRosterTimeout', () => {
    const src = readFileSync(
      resolve(REPO_ROOT, 'src/pages/tournament/TournamentDetails.tsx'),
      'utf8'
    );
    expect(src).toContain('isServerTerminatedRosterTimeout');
    expect(src).toContain('computeRosterRetryDelay');
    expect(src).toContain('readTournamentOnce()');
  });

  it('db-perf-health-check.mjs monitors stranded_retained_hands and frozen_seated_tables in SQL and gate', () => {
    expect(HEALTH_SQL).toContain('stranded_retained_hands');
    expect(HEALTH_SQL).toContain('smarter_private.hand_submissions');
    expect(HEALTH_SQL).toContain('frozen_seated_tables');

    expect(
      evaluateHealthGate({
        cache: { heap_hit_pct: 99.5 },
        severe_bloat_count: 0,
        bloated_tables: [],
        idle_in_tx_over_60s: [],
        stranded_retained_hands: [],
        frozen_seated_tables: [],
      })
    ).toEqual([]);

    const failures = evaluateHealthGate({
      cache: { heap_hit_pct: 99.5 },
      severe_bloat_count: 0,
      bloated_tables: [],
      idle_in_tx_over_60s: [],
      stranded_retained_hands: [
        { submission_id: 's1', table_id: 't1', table_name: 'PLO5 1/2 Madness', age_s: 900 },
      ],
      frozen_seated_tables: [
        { table_id: 't1', name: 'PLO5 1/2 Madness', current_players: 6, idle_s: 1200 },
      ],
    });
    expect(failures).toHaveLength(2);
    expect(failures[0]).toContain('stranded_retained_hands > 10m');
    expect(failures[0]).toContain('PLO5 1/2 Madness');
    expect(failures[1]).toContain('frozen_seated_tables > 15m');
    expect(failures[1]).toContain('PLO5 1/2 Madness');
  });
});
