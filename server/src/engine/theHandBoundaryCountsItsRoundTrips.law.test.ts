/**
 * LAW: THE HAND BOUNDARY COUNTS ITS DATABASE ROUND TRIPS (2026-12-17).
 *
 * The engine (Ashburn) is one full round trip from the database: 91-105 ms of
 * transit was measured on 2026-12-17 for calls that spend 5-15 ms in the
 * database itself. Every call the settlement barrier sends AFTER another one
 * answered adds that trip to the wait between two hands, so the barrier's
 * serial depth is pinned here per shape and a change that adds one fails.
 *
 * The barrier is measured, not described: every database call this file
 * fakes costs exactly one tick of RTT_MS on fake timers, and the number of
 * ticks before postHandTasks releases the next deal IS the number of round
 * trips in series.
 *
 *   tournament (F06 custody): fn_ca_retain_hand_submission,
 *     fn_ca_commit_hand_submission, then the post-commit envelope - which now
 *     reads the hand's accepted F06 permit back in its own transaction
 *     (fn_ca_process_hand_post_commit_obligations_with_f06_receipt), so the
 *     separate fn_f06_finish_hand trip is gone: 4 -> 3.
 *   cash: retain, commit, envelope: 3 (the committed stack read rides beside
 *     the envelope; the table_unlock recount runs after the release, for
 *     every table since TheCashDealDoesNotWaitForTheRecount / wave 2).
 *
 * The other half of the boundary - roster wave, fn_f06_begin_hand, seq-0 and
 * seq-1 - rides under the rest and is pinned by
 * noUnintendedDelayBetweenHands.law.test.ts and
 * PreDealReadOverlapAndGapHardening.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const mocks = vi.hoisted(() => ({
  commit: vi.fn(),
  obligations: vi.fn(),
  leaves: vi.fn(),
  recount: vi.fn(),
}));
vi.mock('../services/supabase.js', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../services/supabase.js')),
  logHandHistory: mocks.commit,
  processHandPostCommitObligations: mocks.obligations,
  processLeavePending: mocks.leaves,
  reconcileTableSeatCount: mocks.recount,
}));
vi.mock('../services/financialAlerts.js', () => ({
  raiseFinancialAlert: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (error: unknown) => String(error),
}));
import { ServerTableEngine } from './ServerTableEngine.js';
import { F06HandPermit } from '../services/F06HandPermit.js';
import { supabase } from '../services/supabase/client.js';
import {
  processHandPostCommitObligations as realEnvelope,
  resetF06ReceiptDoorForTest,
} from '../services/supabase/handProjection.js';

/** The pinned serial depth of the settlement barrier, per shape. */
const SETTLEMENT_BARRIER_ROUND_TRIPS = { tournamentF06: 3, cash: 3 } as const;
/** The trips the hand commit itself costs (retain, then commit). */
const HAND_COMMIT_ROUND_TRIPS = 2;

const RTT_MS = 100;
const rtt = () => new Promise<void>((r) => setTimeout(r, RTT_MS));

const tableId = '00000000-0000-0000-0000-0000000020b1';
const handId = '0b0b0b0b-0000-4000-8000-0000000020b1';
const binding = {
  tournament_id: 'aaaaaaaa-0000-4000-8000-0000000020b1',
  lease_generation: 'bbbbbbbb-0000-4000-8000-0000000020b1',
  table_id: 'cccccccc-0000-4000-8000-0000000020b1',
  lifecycle: '7',
  permit_id: 'dddddddd-0000-4000-8000-0000000020b1',
  hand_number: '9459700',
  custody_id: 'eeeeeeee-0000-4000-8000-0000000020b1',
};
const acceptedRow = (over: Record<string, unknown> = {}) => ({
  ...binding,
  generation: binding.lease_generation,
  state: 'accepted',
  evidence_id: handId,
  ok: true,
  lease_current: true,
  lease_generation_checked: binding.lease_generation,
  ...over,
});

function table() {
  const engine = new ServerTableEngine(tableId) as any;
  engine.tableInfo = {
    id: tableId,
    club_id: 'club',
    tournament_id: null,
    cluster_id: null,
    game_variant: 'nlh',
    small_blind: 1,
    big_blind: 2,
    max_players: 6,
    min_buy_in: 20,
    max_buy_in: 200,
    rake_percent: 0,
    bbj_percent: 0,
  };
  const players = ['a', 'b'].map((user, i) => ({
    user_id: user,
    seat_id: `seat-${user}`,
    seat_joined_at: '2026-12-17T01:00:00.000Z',
    occupancy_id: `occupancy-${user}`,
    seat_number: i + 1,
    stack: i ? 110 : 90,
    is_horse: false,
  }));
  engine.seatedPlayers = players;
  engine.handCount = 9459700;
  engine.currentHandVariant = 'nlh';
  engine.currentHandPotSize = 20;
  engine.currentHandRake = 0;
  engine.currentHandBBJFee = 0;
  engine.currentHandInsuranceNet = 0;
  engine.currentHandContributions = new Map([
    ['a', 10],
    ['b', 10],
  ]);
  engine.currentHandDealtStacks = new Map([
    ['a', 100],
    ['b', 100],
  ]);
  engine.currentHandSeatGenerations = new Map(
    players.map((p) => [p.user_id, { seat_id: p.seat_id, seat_joined_at: p.seat_joined_at }])
  );
  engine.currentHandWinners = [{ userId: 'b', amount: 20 }];
  engine.currentHandStartedAt = Date.now() - 1000;
  engine.lifecycleCanMutate = () => true;
  engine.isTournamentTable = () => false;
  engine.hasCurrentEngineLeaseAuthority = () => true;
  engine.getEngineLeaseAuthority = () => ({ verified: true, generation: 'g', scope: 'cash' });
  engine.finishTerminalBoundaryPersistence = vi.fn();
  engine.announceEnvelopeResolvedAddOns = vi.fn().mockResolvedValue(undefined);
  engine.executePendingSeatMoves = vi.fn().mockResolvedValue(undefined);
  engine.wakeClusterGame = vi.fn();
  engine.killForRestart = vi.fn();
  engine.hub = { emitEvent: vi.fn(), sendToUser: vi.fn() };
  // Steady state: this engine applied the previous hand's envelope, so the
  // committed stacks are read beside this one (the first hand after a start
  // reads them after it, one trip more, by design).
  engine.envelopeChainApplied = true;
  return { engine, players };
}

/** A permit whose hand was attempted (a recovered writer starts there). */
function attemptedPermit(f06Rpc: (name: string) => Promise<{ data: unknown; error: unknown }>) {
  return new F06HandPermit(
    binding,
    async (name) => f06Rpc(name),
    () => true,
    () => true,
    binding.lease_generation
  );
}

let f06Calls: string[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  f06Calls = [];
  // retain + commit: two trips in series (pinned below against handHistory.ts).
  mocks.commit.mockReset().mockImplementation(async () => {
    for (let i = 0; i < HAND_COMMIT_ROUND_TRIPS; i++) await rtt();
    return { handId, settlementCommitted: true };
  });
  mocks.obligations.mockReset().mockImplementation(async (_id: string, options?: any) => {
    await rtt();
    return options?.f06Finish
      ? {
          ok: true,
          hand_id: handId,
          hand_number: 9459700,
          pending_addons: 0,
          f06_finish: acceptedRow(),
        }
      : { ok: true, hand_id: handId, hand_number: 9459700, pending_addons: 0 };
  });
  mocks.leaves.mockReset().mockResolvedValue([]);
  mocks.recount.mockReset().mockImplementation(async () => {
    await rtt();
    return 2;
  });
  vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: null, error: null } as any);
  vi.spyOn(supabase, 'from').mockImplementation((() => {
    const chain: any = {
      select: vi.fn(),
      eq: vi.fn(),
      is: vi.fn(async () => {
        await rtt();
        return {
          data: [
            { user_id: 'a', stack: 90 },
            { user_id: 'b', stack: 110 },
          ],
          error: null,
        };
      }),
    };
    chain.select.mockReturnValue(chain);
    chain.eq.mockReturnValue(chain);
    return chain;
  }) as any);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetF06ReceiptDoorForTest();
});

/** Round trips in series before the deal barrier releases. */
async function barrierRoundTrips(engine: any, players: unknown[]): Promise<number> {
  let released = false;
  const barrier = engine.postHandTasks(players, 1).then(() => {
    released = true;
  });
  let trips = 0;
  for (; !released && trips < 20; trips++) await vi.advanceTimersByTimeAsync(RTT_MS);
  await barrier;
  // A trip still on the wire at release (the recount tail) is not the deal's.
  await vi.advanceTimersByTimeAsync(RTT_MS * 4);
  return trips;
}

describe('the settlement barrier is a fixed number of round trips in series', () => {
  it('tournament (F06 custody): retain, commit, envelope with the permit read back - no finish trip', async () => {
    const { engine, players } = table();
    const permit = attemptedPermit(async (name) => {
      // Answers correctly, so a regression is counted (4 trips), not hung.
      f06Calls.push(name);
      await rtt();
      return { data: acceptedRow(), error: null };
    });
    engine.f06CurrentPermit = permit;
    expect(await barrierRoundTrips(engine, players)).toBe(
      SETTLEMENT_BARRIER_ROUND_TRIPS.tournamentF06
    );
    expect(mocks.obligations).toHaveBeenCalledWith(handId, {
      f06Finish: {
        tournamentId: binding.tournament_id,
        leaseGeneration: binding.lease_generation,
        permitId: binding.permit_id,
      },
    });
    expect(f06Calls).toEqual([]);
    expect(engine.f06CurrentPermit).toBeNull();
  });

  it('a receipt that proves less sends fn_f06_finish_hand exactly as before (one trip more)', async () => {
    for (const weaker of [
      { lease_current: false },
      { state: 'reserved' },
      { evidence_id: '0c0c0c0c-0000-4000-8000-0000000020b1' },
      { generation: '0d0d0d0d-0000-4000-8000-0000000020b1' },
      { hand_number: '9459701' },
      { lease_generation_checked: '0d0d0d0d-0000-4000-8000-0000000020b1' },
    ]) {
      f06Calls = [];
      mocks.obligations.mockImplementation(async () => {
        await rtt();
        return {
          ok: true,
          hand_id: handId,
          hand_number: 9459700,
          pending_addons: 0,
          f06_finish: acceptedRow(weaker),
        };
      });
      const { engine, players } = table();
      engine.f06CurrentPermit = attemptedPermit(async (name) => {
        f06Calls.push(name);
        await rtt();
        return { data: acceptedRow(), error: null };
      });
      expect(await barrierRoundTrips(engine, players)).toBe(
        SETTLEMENT_BARRIER_ROUND_TRIPS.tournamentF06 + 1
      );
      expect(f06Calls).toEqual(['fn_f06_finish_hand']);
      expect(engine.f06CurrentPermit).toBeNull();
    }
  });

  it('cash: retain, commit, envelope; the recount is not in the barrier', async () => {
    const { engine, players } = table();
    expect(await barrierRoundTrips(engine, players)).toBe(SETTLEMENT_BARRIER_ROUND_TRIPS.cash);
    expect(mocks.obligations).toHaveBeenCalledWith(handId);
    expect(mocks.recount).toHaveBeenCalledTimes(1);
  });

  it('a tournament table does not wait for the recount either', () => {
    const { engine } = table();
    engine.isTournamentTable = () => true;
    expect(engine.dealWaitsForRecount()).toBe(false);
  });
});

describe('the envelope door', () => {
  function rpcAnswering(answers: Record<string, { data: unknown; error: unknown }>) {
    const sent: Array<{ name: string; args: unknown }> = [];
    vi.spyOn(supabase, 'rpc').mockImplementation(((name: string, args: unknown) => {
      sent.push({ name, args });
      const answer = answers[name] ?? { data: null, error: { code: 'XX', message: 'unexpected' } };
      const builder: any = {
        setHeader: () => builder,
        then: (ok: any, bad: any) => Promise.resolve(answer).then(ok, bad),
      };
      return builder;
    }) as any);
    return sent;
  }
  const f06Finish = {
    tournamentId: binding.tournament_id,
    leaseGeneration: binding.lease_generation,
    permitId: binding.permit_id,
  };

  it('asks the read-back door once, for the requested hand only, and returns its receipt', async () => {
    vi.useRealTimers();
    const sent = rpcAnswering({
      fn_ca_process_hand_post_commit_obligations_with_f06_receipt: {
        data: { ok: true, hand_id: handId, hand_number: 9459700, f06_finish: acceptedRow() },
        error: null,
      },
    });
    const out = await realEnvelope(handId, { f06Finish });
    expect(sent).toEqual([
      {
        name: 'fn_ca_process_hand_post_commit_obligations_with_f06_receipt',
        args: {
          p_hand_id: handId,
          p_tournament_id: binding.tournament_id,
          p_lease_generation: binding.lease_generation,
          p_permit_id: binding.permit_id,
        },
      },
    ]);
    expect(out.f06_finish).toEqual(acceptedRow());
  });

  it('an engine ahead of its migration asks the plain envelope (nothing reached a transaction)', async () => {
    vi.useRealTimers();
    const sent = rpcAnswering({
      fn_ca_process_hand_post_commit_obligations_with_f06_receipt: {
        data: null,
        error: { code: 'PGRST202', message: 'Could not find the function' },
      },
      fn_ca_process_hand_post_commit_obligations: {
        data: { ok: true, hand_id: handId, hand_number: 9459700 },
        error: null,
      },
    });
    const out = await realEnvelope(handId, { f06Finish });
    expect(out.ok).toBe(true);
    expect(out.f06_finish).toBeUndefined();
    expect(sent.map((s) => s.name)).toEqual([
      'fn_ca_process_hand_post_commit_obligations_with_f06_receipt',
      'fn_ca_process_hand_post_commit_obligations',
    ]);
    // Remembered: the next hand does not pay the refused trip again.
    sent.length = 0;
    await realEnvelope(handId, { f06Finish });
    expect(sent.map((s) => s.name)).toEqual(['fn_ca_process_hand_post_commit_obligations']);
  });

  it('without an F06 request nothing changes: the plain envelope, exactly as before', async () => {
    vi.useRealTimers();
    const sent = rpcAnswering({
      fn_ca_process_hand_post_commit_obligations: {
        data: { ok: true, hand_id: handId, hand_number: 9459700 },
        error: null,
      },
    });
    await realEnvelope(handId);
    expect(sent.map((s) => s.name)).toEqual(['fn_ca_process_hand_post_commit_obligations']);
  });
});

describe('the counted path is the real one', () => {
  const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
  it('the hand commit is retain then commit: exactly two awaited RPCs on the submission path', () => {
    const src = read('../services/supabase/handHistory.ts');
    const body = src.slice(
      src.indexOf("const retained = await supabase.rpc('fn_ca_retain_hand_submission'", 30_000)
    );
    const loop = body.slice(0, body.indexOf('const result = (data ?? {}) as AtomicCommitResult;'));
    // The retain, then ONE of the two commit doors (a ternary): two trips.
    expect(loop.match(/await supabase\.rpc\(/g)?.length).toBe(3);
    expect(loop).toMatch(
      /submission\s*\?\s*await supabase\.rpc\('fn_ca_commit_hand_submission', submission\)\s*:\s*await supabase\.rpc\('fn_ca_commit_hand_settlement', payload\)/
    );
    expect(loop.match(/fn_ca_retain_hand_submission/g)?.length).toBe(1);
  });
  it('the barrier finishes the accepted permit from the envelope receipt', () => {
    const src = read('./ServerTableEngineSettlement.ts');
    expect(src).toMatch(
      /processHandPostCommitObligations\(\s*v_handHistoryId,\s*\.\.\.this\.f06EnvelopeOptions\(snap\.handNumber\)\s*\)/
    );
    expect(src).toMatch(
      /finishF06AcceptedHand\(\s*String\(snap\.handNumber\),\s*v_handHistoryId,\s*outcome\.f06_finish\s*\)/
    );
  });
  it('the read-back door speaks the post-commit contract like the plain envelope', () => {
    const src = read('../services/supabase/handProjection.ts');
    expect(src).toMatch(/speakPostCommitContract\(\s+supabase\.rpc\(F06_RECEIPT_DOOR,/);
    expect(src).toContain(
      "const F06_RECEIPT_DOOR = 'fn_ca_process_hand_post_commit_obligations_with_f06_receipt';"
    );
  });
  it('the migration that installs the read-back door adds a read and no lock', () => {
    const dir = fileURLToPath(new URL('../../../supabase/migrations/', import.meta.url));
    const file = readdirSync(dir).find((f: string) =>
      f.endsWith('_the_accepted_f06_finish_rides_the_envelope.sql')
    );
    expect(file).toBeTruthy();
    const sql = readFileSync(dir + file, 'utf8');
    expect(sql).toContain(
      'v_answer := public.fn_ca_process_hand_post_commit_obligations(p_hand_id);'
    );
    expect(sql).not.toMatch(/FOR (UPDATE|SHARE|KEY SHARE|NO KEY UPDATE)/);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\s+(INTO|FROM|public\.|smarter_private\.)/i);
    expect(sql).not.toMatch(/advisory/);
  });
});
