/**
 * LAW: A TOURNAMENT BREAK NEVER EMPTIES A HORSE'S MEMORY (2026-12-25, PLO lead-26 worker seat37; option
 * aTournamentBreakKeepsTheHorsesMemory, default OFF; bars seat37/BARS.md a8920c42, written before this code).
 *
 * WHY. Dec 24 4:00 AM - Dec 25 7:00 AM Central, five engine boots: 2,116 Horse decisions ran with NO observer memory
 * (the decision record's view `om` = {v: 0, d: 'uc'}): no own view, no stored profiles, no winner reads. All were
 * tournaments; 1,957 (92.5%) were stamped in minute 55-59 of the hour, when synchronized events go on a break while
 * hands are still being played, 109 in minute 00-04. The continuity read's zero-tolerance check C3 (a Horse that read
 * two views in one hand) counted 286 of them (of 308). Cause: HorseObserverReadContext read a paused level clock
 * (issue level_timing_paused) only for a satellite whose award depth is unavailable (#10011, Nov 7); every other
 * event derived no context. Record: docs/horse-root-causes.d/a-tournament-break-emptied-a-horses-memory.md.
 *
 * WHAT IS PINNED.
 *  B1. The engine's mark (breakKeepsMemory) on a paused snapshot gives the SAME context key as the same hand with a
 *      complete context; without the mark (option off) there is none, as before. The mark never widens anything
 *      else: not on break, a cache generation that did not see the pause, an ante rule that disagrees with the
 *      hand's domain, any other issue, no format contract: no context, marked or not. Satellites: unchanged.
 *  B2. Through the real observer store: a Horse that learned an opponent reads him at a marked paused decision in
 *      the view (serial) its complete-context decision read; unmarked it reads nothing (serial 0, unknown_context).
 *  B3. Cost: the marked derivation does no more work than the paused satellite path that is live: the same guards and
 *      lookups, each entered as often, by COUNTED calls, blocks and reads (testing/countedWork.ts), never by time. Its
 *      times are printed and judge nothing: on a machine at load 60-79 the old 1.25x line read 1.62, then 0.97.
 *  The switch: the main thread's gate reads the option from the delivered configuration; absent or unreadable: off.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import {
  horseObserverReadContextFromRequest,
  horseObserverReadContextKey,
  tournamentBreakKeepsMemoryMarked,
  TOURNAMENT_BREAK_KEEPS_MEMORY_FIELD,
} from './HorseObserverReadContext.js';
import { HorseObserverReads } from './horseDecision/observerReads.js';
import {
  noteTournamentBreakMemorySwitchDelivered,
  setTournamentBreakKeepsMemoryForTest,
  tournamentBreakKeepsMemoryOn,
} from './horseDecision/tournamentBreakMemorySwitch.js';
import {
  markTournamentBreakMemoryKept,
  takeTournamentBreakMemoryKept,
} from './horseDecision/tournamentBreakMemoryReceipt.js';
import { tournamentBreakKeepsMemoryGate } from './horseDecision/responseValidation.js';
import { decisionRequest } from '../testing/horseRegression/plan/fixture.js';
import { countReads, startWorkCounter, type WorkCounter } from '../testing/countedWork.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const INCOMPLETE = 'TOURNAMENT_CONTEXT_INCOMPLETE';
type Req = ReturnType<typeof decisionRequest>;

/** One MTT hand (format contract present, not a satellite). `issues` empty = a complete context. */
function mttRequest(
  issues: readonly string[],
  opts: { mark?: boolean; onBreak?: boolean } = {}
): Req {
  const request = decisionRequest();
  const gs = request.gameState;
  gs.gameMode = 'tournament';
  gs.format = 'mtt';
  gs.publicMemoryDomain = { version: 1, speed: 'table', ante: 'none' };
  gs.ante = 0;
  gs.bigBlindAnte = false;
  const complete = issues.length === 0;
  const all = complete ? [] : [INCOMPLETE, ...issues];
  const tournamentId = '77eb7e69-128b-46db-bc59-1aed5e04d9bb';
  const status = complete ? ('complete' as const) : ('incomplete' as const);
  gs.tournament = {
    tournamentId,
    contextStatus: status,
    contextIssues: [...all],
    sourceAgeMs: 1,
    contextProvenance: {
      version: 1 as const,
      readAtMs: 3,
      status,
      issues: [...all],
      ageMs: 1,
      source: {
        version: 1 as const,
        tournamentId,
        cacheId: tournamentId,
        generation: 1,
        readStartedAtMs: 1,
        readCompletedAtMs: 2,
        contextDigest: '1'.repeat(64),
        contextStatus: status,
        contextIssues: [...all],
        mttFormatContract: 'mtt-v2' as const,
      },
      projection: {
        tableId: request.fence.split(':')[0],
        handNumber: 1000100,
        actorId: request.player.user_id,
        actorSeat: request.player.seat,
        dealerSeat: gs.dealerSeat ?? null,
        dealtSeatIds: [1, 2],
        smallBlind: 1,
        bigBlind: gs.bigBlind,
        ante: 0,
        gameVariant: gs.gameVariant!,
      },
    },
    currentBigBlind: gs.bigBlind,
    currentSmallBlind: 1,
    currentAnte: 0,
    onBreak: opts.onBreak ?? issues.includes('level_timing_paused'),
    ...(opts.mark ? { [TOURNAMENT_BREAK_KEEPS_MEMORY_FIELD]: true } : {}),
  } as never;
  return request;
}
const keyOf = (r: Req) => horseObserverReadContextKey(horseObserverReadContextFromRequest(r));
const PAUSED = ['level_timing_paused'];

afterEach(() => {
  HorseMind.reset();
  setTournamentBreakKeepsMemoryForTest(false);
  takeTournamentBreakMemoryKept();
});

describe("a tournament break never empties a Horse's memory", () => {
  // before the first case: work is counted only in functions first called after this (countedWork.ts)
  let counter: WorkCounter;
  beforeAll(() => {
    counter = startWorkCounter(['.law.test.ts']);
  });
  afterAll(() => counter.stop());

  it('B1: off, a paused clock alone derives no context (the measured defect, kept byte for byte)', () => {
    expect(keyOf(mttRequest([]))).not.toBeNull();
    expect(horseObserverReadContextFromRequest(mttRequest(PAUSED))).toBeNull();
  });

  it('B1: on, the marked paused snapshot reads the same context key as the hand with a complete context', () => {
    const complete = keyOf(mttRequest([]));
    const marked = keyOf(mttRequest(PAUSED, { mark: true }));
    expect(complete).not.toBeNull();
    expect(marked).toBe(complete);
    expect(horseObserverReadContextFromRequest(mttRequest(PAUSED, { mark: true }))).toMatchObject({
      format: 'mtt',
      dealtCount: 2,
      version: 2,
    });
  });

  it('B1: the mark widens nothing but the pause itself', () => {
    for (const mark of [false, true]) {
      // not on break
      expect(keyOf(mttRequest(PAUSED, { mark, onBreak: false }))).toBeNull();
      // the cache generation did not see the pause
      const unseen = mttRequest(PAUSED, { mark });
      unseen.gameState.tournament!.contextProvenance!.source!.contextIssues = [INCOMPLETE];
      expect(keyOf(unseen)).toBeNull();
      // the hand's ante rule disagrees with its public memory domain
      const rules = mttRequest(PAUSED, { mark });
      rules.gameState.publicMemoryDomain = { version: 1, speed: 'table', ante: 'big_blind' };
      expect(keyOf(rules)).toBeNull();
      // an issue outside the public-memory list beside the pause
      for (const other of [
        'blind_level_cache_lag',
        'level_timing_missing',
        'tournament_context_warming',
      ])
        expect(keyOf(mttRequest([...PAUSED, other], { mark }))).toBeNull();
      // no MTT format contract (a sit and go, a spin)
      const noContract = mttRequest(PAUSED, { mark });
      delete (
        noContract.gameState.tournament!.contextProvenance!.source as { mttFormatContract?: string }
      ).mttFormatContract;
      expect(keyOf(noContract)).toBeNull();
      // another incomplete issue alone is not a pause: the mark is not read
      expect(keyOf(mttRequest(['blind_level_cache_lag'], { mark }))).toBeNull();
    }
    // only the literal true is a mark
    for (const value of [1, 'true', {}, null, false]) {
      const r = mttRequest(PAUSED);
      (r.gameState.tournament as unknown as Record<string, unknown>)[
        TOURNAMENT_BREAK_KEEPS_MEMORY_FIELD
      ] = value;
      expect(tournamentBreakKeepsMemoryMarked(r.gameState.tournament)).toBe(false);
      expect(keyOf(r)).toBeNull();
    }
  });

  it('B1: the satellite path reads the pause with or without the mark, as before', () => {
    const sat = ['satellite_award_depth_unavailable', 'level_timing_paused'];
    const off = keyOf(mttRequest(sat));
    expect(off).not.toBeNull();
    expect(keyOf(mttRequest(sat, { mark: true }))).toBe(off);
    expect(off).toBe(keyOf(mttRequest([])));
  });

  it('B2: the Horse reads its opponent at a marked paused decision in the view its complete decision read', () => {
    let at = 1000;
    const bank = new HorseObserverReads(64, 64, () => at);
    const opponentOf = (r: Req) =>
      r.gameState.players.find((p) => p.user_id !== r.player.user_id)!.user_id;
    const held = (r: Req) => HorseMind.getStats(opponentOf(r))?.hands ?? 0;
    const stamp = (r: Req): Req => {
      r.decisionTimeMs = at;
      return r;
    };
    // the hand's first decision: a complete context; the Horse's view learns the opponent
    const first = stamp(mttRequest([]));
    bank.run(first, () => HorseMind.importStats([{ user_id: opponentOf(first), hands: 37 }]));
    const firstNote = bank.viewNote(first)!;
    expect(firstNote.v).toBeGreaterThan(0);
    // the break starts; option off: the same Horse, the same hand, an empty memory
    at += 1000;
    const off = stamp(mttRequest(PAUSED));
    let offHeld = -1;
    bank.run(off, () => (offHeld = held(off)));
    expect(offHeld).toBe(0);
    expect(bank.viewNote(off)).toMatchObject({ v: 0, d: 'unknown_context', n: 0 });
    expect(takeTournamentBreakMemoryKept()).toBe(false);
    // option on (the engine marked the snapshot): the view it read before, with what it holds
    at += 1000;
    const on = stamp(mttRequest(PAUSED, { mark: true }));
    let onHeld = -1;
    bank.run(on, () => (onHeld = held(on)));
    expect(onHeld).toBe(37);
    const onNote = bank.viewNote(on)!;
    expect(onNote.v).toBe(firstNote.v);
    expect(onNote.d).not.toBe('unknown_context');
    expect(onNote.n).toBe(firstNote.n);
    // the per-hand receipt mark is set by that decision only, and taken once
    expect(takeTournamentBreakMemoryKept()).toBe(true);
    expect(takeTournamentBreakMemoryKept()).toBe(false);
    markTournamentBreakMemoryKept();
    expect(takeTournamentBreakMemoryKept()).toBe(true);
  });

  it('the switch is read from the delivered configuration; absent or unreadable is off', () => {
    expect(tournamentBreakKeepsMemoryOn()).toBe(false);
    for (const bad of [undefined, null, 7, 'x', {}, { states: 'no' }])
      expect(tournamentBreakKeepsMemoryGate(bad)).toBe(false);
    noteTournamentBreakMemorySwitchDelivered(true);
    expect(tournamentBreakKeepsMemoryOn()).toBe(true);
    noteTournamentBreakMemorySwitchDelivered(false);
    expect(tournamentBreakKeepsMemoryOn()).toBe(false);
    noteTournamentBreakMemorySwitchDelivered('yes' as never);
    expect(tournamentBreakKeepsMemoryOn()).toBe(false);
  });

  it('B3 cost: with aTournamentBreakKeepsTheHorsesMemory on, the marked derivation does no more work than the satellite pause already does live', () => {
    const complete = mttRequest([]);
    const marked = mttRequest(PAUSED, { mark: true });
    const satellite = mttRequest(['satellite_award_depth_unavailable', 'level_timing_paused']);
    const workOf = (request: Req) => {
      const counted = countReads(request);
      let key: string | null = null;
      const work = counter.count(
        () => (key = horseObserverReadContextKey(horseObserverReadContextFromRequest(counted.view)))
      );
      return { ...work, reads: counted.reads(), key };
    };
    const on = workOf(marked);
    const live = workOf(satellite);
    const again = workOf(marked);
    // both derive the context, and the counts are the code's own: a second run reads the same numbers
    expect(on.key).not.toBeNull();
    expect(on.key).toBe(live.key);
    expect(again).toEqual(on);
    // The same guards and lookups, each entered as often. Two differences are allowed and named: the mark is asked once,
    // and the satellite's second issue gives it more turns of the per-issue callbacks, so the marked path has fewer.
    const perIssue = /^(\(anonymous\)|text) /;
    const extra = [...on.calls].filter(([name, n]) => {
      const reference = live.calls.get(name) ?? 0;
      return perIssue.test(name) ? n > reference : n !== reference;
    });
    expect(extra).toEqual([['tournamentBreakKeepsMemoryMarked HorseObserverReadContext.ts', 1]]);
    const skipped = [...live.calls.keys()].filter((name) => !on.calls.has(name));
    expect(skipped).toEqual([]);
    expect(on.blocks).toBeLessThanOrEqual(live.blocks);
    expect(on.reads).toBeLessThanOrEqual(live.reads);

    // Time, printed only, and slower than live because the counters are in the code. It never decides: the counts above do.
    const N = 20_000;
    const derive = (r: Req) => () => {
      for (let i = 0; i < N; i++) horseObserverReadContextFromRequest(r);
    };
    const cost = measureRelativeCost(derive(marked), derive(satellite), {
      warmupRounds: 2,
      rounds: 7,
    });
    // against a complete context, which skips every check of an incomplete snapshot (seat37/BARS-NOTE-B3.md)
    const againstComplete = measureRelativeCost(derive(marked), derive(complete), {
      warmupRounds: 1,
      rounds: 5,
    });
    console.info(
      `[break memory] marked ${((cost.subjectMs / N) * 1000).toFixed(2)} us, paused satellite ` +
        `${((cost.referenceMs / N) * 1000).toFixed(2)} us per derivation, ratio ${cost.ratio.toFixed(2)}; ` +
        `against a complete context ${againstComplete.ratio.toFixed(2)}x (times printed, not judged); ` +
        `work ${on.blocks} blocks and ${on.reads} reads, satellite ${live.blocks} and ${live.reads}`
    );
  });
});
