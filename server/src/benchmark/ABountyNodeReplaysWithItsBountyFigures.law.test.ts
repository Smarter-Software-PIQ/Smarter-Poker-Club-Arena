/**
 * LAW: a replayed bounty-event node decides with its bounty figures, and a replay never runs a bounty node it could
 * not price as a regular event (NLH lane, 2026-12-10;
 * docs/horse-root-causes.d/a-replayed-bounty-node-carried-no-bounty-figures.md).
 *
 * The live decision context of a PKO, bounty or mystery event carries bountyFactor, the funded pools, the mean head,
 * the mystery inventory and each seat's head. The recorded public node carried only the event FLAGS, so every replay of
 * a bounty event (55% of people's tournament hands) ran it as a regular event, grades included. Pinned here:
 *  - the live capture records the figures of a bounty event, with heads by seat for the dealt seats only;
 *  - stateAt installs recorded figures ('recorded'), installs rebuilt ones for an older node ('reconstructed'), and
 *    names a bounty node with neither 'missing';
 *  - the grading replays refuse a 'missing' node (line.refused) and never hand it to the brain;
 *  - ReplayBountyAsOf counts only what happened strictly before the decision, and its pool share is the live formula.
 */
import { describe, expect, it } from 'vitest';
import FIXTURE from '../engine/horseComplaints/qq-opener-folds-to-an-all-in-3-bet.fixture.json';
import {
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../engine/HorseComplaintReplay.js';
import { captureHorsePublicTournamentStage } from '../engine/HorsePublicTournamentStage.js';
import { deriveContext, type TournamentBrainContext } from '../services/TournamentBrainContext.js';
import type { HandConfig } from '../types.js';
import { replayJob, type ReplayLine } from './MemoryOnRealNodeReplay.js';
import { ReplayBountyAsOf, type BountyEventRecord } from './ReplayBountyAsOf.js';

const T = Date.parse('2026-12-01T12:00:00Z');
const TID = '00000000-0000-4000-8000-0000000b0001';
const ids: Record<number, string> = {
  1: 'h1',
  2: 'h2',
  4: 'h4',
  5: 'person-5',
  6: 'h6',
  7: 'h7',
  8: 'h8',
  9: 'h9',
};
const FX = FIXTURE as unknown as {
  hole: Record<string, ExtractedHand['horseHoleCards'][string]>;
  actions: ComplaintAction[];
};
const NODE_ORD = 11; // the Horse in seat 2 (QQ) facing seat 5's all-in 3-bet

/** The fixture hand, made a PKO event. `figures`: the bounty block each recorded stage carries (absent = before 2026-12-10). */
function pkoHand(figures?: Record<string, unknown>): ExtractedHand {
  return {
    handId: '00000000-0000-4000-8000-0000000b0099',
    tournamentId: TID,
    variant: 'nlh',
    bigBlind: 150,
    smallBlind: 75,
    players: Object.entries(ids).map(([seat, userId]) => ({
      seat: Number(seat),
      userId,
      isHorse: userId.startsWith('h'),
    })),
    horseHoleCards: { h2: FX.hole['2']! },
    actions: FX.actions.map((a) => {
      const pn = a.publicNode
        ? {
            ...a.publicNode,
            tournamentStage: {
              ...(a.publicNode.tournamentStage as Record<string, unknown>),
              isPko: true,
              isBounty: true,
              ...(figures ? { bounty: figures } : {}),
            },
          }
        : undefined;
      return {
        ...a,
        userId: ids[a.seat],
        timestamp: T + a.ord,
        ...(pn ? { publicNode: pn } : {}),
      } as ComplaintAction;
    }),
  };
}
const nodeOf = (h: ExtractedHand) => h.actions.find((a) => a.ord === NODE_ORD)!;
const tournamentOf = (st: ReturnType<typeof stateAt>) =>
  (st.gs as unknown as { tournament: Record<string, unknown> }).tournament;

const RECORDED = {
  rules: 'tournament-bounty-public-v1',
  bountyFactor: 0.5,
  prizePoolCents: 100_000,
  bountyPoolCents: 100_000,
  meanBountyCents: 1_200,
  mysteryChestsLeft: 0,
  mysteryMeanCents: 0,
  mysteryTopCents: 0,
  mysteryTopLive: false,
  headsBySeat: [
    [2, 1_000],
    [5, 4_000],
    [10, 9_999], // not a seat of this hand: never installed
  ],
};

/** A PKO event: three entries of 20 (10 to the bounty pool, 10 to the prize pool), one knockout at T+5 by h2 of h4. */
const EVENT: BountyEventRecord = {
  id: TID,
  is_pko: true,
  is_bounty: true,
  is_mystery_bounty: false,
  is_rebuy: false,
  is_reentry: false,
  bounty_amount: 10,
  guaranteed_prize: 0,
  prize_pool: 40,
  bounty_pool: 40,
  ent: [
    [T - 100, 'h2', 'tournament_buyin', 20],
    [T - 90, 'h4', 'tournament_buyin', 20],
    [T - 80, 'person-5', 'tournament_buyin', 20],
    [T + 1_000, 'h6', 'tournament_buyin', 20], // a late entry after the decision
  ],
  reg: [
    [T - 100, 'h2'],
    [T - 90, 'h4'],
    [T - 80, 'person-5'],
    [T + 1_000, 'h6'],
  ],
  ko: [
    [T + 5, 'h4', 'h2', 5, 5],
    [T + 2_000, 'person-5', 'h2', 7.5, 7.5], // after the decision: never counted
  ],
  ch: [],
};

describe('a bounty node replays with its bounty figures', () => {
  it('the live capture records the figures of a bounty event, heads by dealt seat only', () => {
    const config = { isTournament: true, smallBlind: 10, bigBlind: 20, ante: 0 } as HandConfig;
    const context = {
      schemaVersion: 1,
      contextStatus: 'complete',
      contextIssues: [],
      format: 'mtt',
      entrants: 60,
      playersLeft: 30,
      spotsPaid: 9,
      seatsPerTable: 9,
      currentLevel: 3,
      currentSmallBlind: 10,
      currentBigBlind: 20,
      currentAnte: 0,
      anteType: 'per_player',
      inMoney: false,
      nearBubble: false,
      finalTable: false,
      handForHandExpected: false,
      onBreak: false,
      registrationOpen: false,
      lateRegistrationOpen: false,
      reentryOpen: false,
      rebuyOpen: false,
      addOnPeriodOpen: false,
      isPko: true,
      isBounty: true,
      isMysteryBounty: false,
      mysteryBountyStage: 'none',
      satellite: false,
      satelliteSeats: 0,
      bountyFactor: 0.4,
      prizePoolCents: 60_000,
      bountyPoolCents: 40_000,
      meanBountyCents: 1_300,
      mysteryChestsLeft: 0,
      mysteryMeanCents: 0,
      mysteryTopCents: 0,
      mysteryTopLive: false,
      bountyByUser: { u1: 1_000, u2: 2_500, elsewhere: 9_000 },
    } as unknown as TournamentBrainContext;
    const read = () => ({ context, status: 'complete' as const, issues: [], ageMs: 5 });
    const seated = [
      { seat: 3, user_id: 'u2' },
      { seat: 1, user_id: 'u1' },
      { seat: 4, user_id: 'u-no-head' },
    ];
    const stage = captureHorsePublicTournamentStage(config, read, seated) as Record<
      string,
      unknown
    >;
    expect(stage.status).toBe('captured');
    expect(stage.bounty).toEqual({
      rules: 'tournament-bounty-public-v1',
      bountyFactor: 0.4,
      prizePoolCents: 60_000,
      bountyPoolCents: 40_000,
      meanBountyCents: 1_300,
      mysteryChestsLeft: 0,
      mysteryMeanCents: 0,
      mysteryTopCents: 0,
      mysteryTopLive: false,
      headsBySeat: [
        [1, 1_000],
        [3, 2_500],
      ],
    });
    expect(JSON.stringify(stage)).not.toMatch(/u1|u2|elsewhere|ByUser/);
    // a regular event records no bounty block and never reads the heads
    Object.assign(context, { isPko: false, isBounty: false });
    Object.defineProperty(context, 'bountyByUser', {
      get() {
        throw Error('heads read outside a bounty event');
      },
    });
    expect(
      (captureHorsePublicTournamentStage(config, read, seated) as Record<string, unknown>).bounty
    ).toBe(undefined);
  });

  it('stateAt installs recorded figures, by seat, and says so', () => {
    const h = pkoHand(RECORDED);
    const st = stateAt(h, nodeOf(h));
    expect(st.bounty).toBe('recorded');
    const t = tournamentOf(st);
    expect(t).toMatchObject({
      bountyFactor: 0.5,
      prizePoolCents: 100_000,
      bountyPoolCents: 100_000,
      meanBountyCents: 1_200,
    });
    expect(t.bountyByUser).toEqual({ p2: 1_000, p5: 4_000 });
    expect(t.bounty).toBe(undefined);
  });

  it('a node recorded without figures is missing them, rebuilt as of the decision it is reconstructed', () => {
    const h = pkoHand();
    expect(stateAt(h, nodeOf(h)).bounty).toBe('missing');
    expect(stateAt(h, nodeOf(h), { bountyAsOf: null }).bounty).toBe('missing');
    const source = new ReplayBountyAsOf({ [TID]: EVENT });
    const st = stateAt(h, nodeOf(h), { bountyAsOf: source.figuresAt(TID, T + NODE_ORD) });
    expect(st.bounty).toBe('reconstructed');
    const t = tournamentOf(st);
    // three entries before the decision (the late one after it is not counted): 30 in each pool
    expect(t).toMatchObject({ bountyFactor: 0.5, bountyPoolCents: 3_000, prizePoolCents: 3_000 });
    // h2 took h4's head (half to his own): 15; person-5 10; h4 knocked out
    expect(t.bountyByUser).toEqual({ p2: 1_500, p5: 1_000 });
    expect(t.meanBountyCents).toBe(1_250);
    // a regular event is untouched
    const reg = FX.actions.find((a) => a.ord === NODE_ORD)!;
    const regular = stateAt({ ...h, actions: FX.actions as ComplaintAction[] }, reg);
    expect(regular.bounty).toBe('not_bounty');
    expect(tournamentOf(regular).bountyFactor).toBe(undefined);
  });

  it('the grading replay refuses a bounty node it cannot price and replays it with its figures when it can', () => {
    const run = (hand: ExtractedHand, bounty: ReplayBountyAsOf | null) => {
      const lines: ReplayLine[] = [];
      const { meta } = replayJob(
        { hands: [{ hand, nodes: [{ seat: 2, street: 'preflop', ord: NODE_ORD }] }] },
        [],
        {
          seeds: [1],
          memory: { history: null, betRead: null, allowMemoryOff: true, bounty },
          onLine: (l) => lines.push(l),
        }
      );
      return { line: lines[0]!, meta };
    };
    const refused = run(pkoHand(), null);
    expect(refused.line.bounty).toBe('missing');
    expect(refused.line.refused).toBe('bounty_figures_missing');
    expect(refused.line.arms).toBe(undefined);
    expect(refused.meta.bounty).toBe('none');
    const rebuilt = run(pkoHand(), new ReplayBountyAsOf({ [TID]: EVENT }));
    expect(rebuilt.meta.bounty).toBe('asof');
    expect(rebuilt.line.bounty).toBe('reconstructed');
    expect(rebuilt.line.refused).toBe(undefined);
    expect(Object.keys(rebuilt.line.arms ?? {})).toEqual(['off']);
    const recorded = run(pkoHand(RECORDED), null);
    expect(recorded.line.bounty).toBe('recorded');
    expect(recorded.line.arms?.off).toBeDefined();
  });

  it('ReplayBountyAsOf counts only what happened before the decision; its pool share is the live formula', () => {
    const source = new ReplayBountyAsOf([EVENT]);
    expect(source.figuresAt(TID, T + 5)!.bountyByUser).toEqual({
      h2: 1_000,
      h4: 1_000,
      'person-5': 1_000,
    });
    expect(source.figuresAt(TID, T + 6)!.bountyByUser).toEqual({ h2: 1_500, 'person-5': 1_000 });
    expect(source.figuresAt(TID, T + 2_001)!.bountyByUser).toEqual({ h2: 2_250, h6: 1_000 });
    expect(source.figuresAt('another-event', T)).toBe(null);
    expect(source.figuresAt(TID, null)).toBe(null);
    // the guarantee is the floor of the paid prize pool, as in deriveContext
    const guaranteed = new ReplayBountyAsOf([{ ...EVENT, guaranteed_prize: 90 }]).figuresAt(
      TID,
      T
    )!;
    expect(guaranteed.prizePoolCents).toBe(9_000);
    // after every entry the share equals the live derivation from the same row
    const live = deriveContext(
      {
        format_contract: 'mtt-v1',
        effective_max_players: 200,
        tournament_type: 'MTT',
        status: 'RUNNING',
        game_type: 'NLH',
        variant: 'bounty',
        max_players: 200,
        table_size: 8,
        payout_structure: JSON.stringify([{ place: 1, percentage: 100 }]),
        blind_structure: JSON.stringify([
          { level: 1, smallBlind: 50, bigBlind: 100, ante: 0, durationMinutes: 10 },
        ]),
        current_level: 0,
        level_started_at: new Date(T - 60_000).toISOString(),
        started_at: new Date(T - 60_000).toISOString(),
        buy_in_amount: 10,
        buy_in_fee: 0,
        starting_chips: 5000,
        is_pko: true,
        is_bounty: true,
        is_mystery_bounty: false,
        prize_pool: 40,
        bounty_pool: 40,
        guaranteed_prize: 0,
        prize_pool_finalized: true,
      } as never,
      2,
      4,
      10_000,
      [5_000, 5_000],
      [],
      [],
      0,
      {},
      T
    );
    const end = source.figuresAt(TID, T + 3_000)!;
    expect(end.bountyFactor).toBeCloseTo(live.bountyFactor, 12);
    expect(end.bountyPoolCents).toBe(live.bountyPoolCents);
    expect(end.prizePoolCents).toBe(live.prizePoolCents);
    // mystery: a chest whose award was reserved before the decision is claimed; one created after it does not exist
    const mystery = new ReplayBountyAsOf([
      {
        ...EVENT,
        is_pko: false,
        is_mystery_bounty: true,
        mystery_activated_ms: T - 10,
        ch: [
          [T - 10, 5_000, 'claimed', T - 1],
          [T - 10, 2_000, 'claimed', T + 50],
          [T - 10, 1_000, 'available', null],
          [T + 100, 9_000, 'available', null],
        ],
      },
    ]).figuresAt(TID, T)!;
    expect(mystery).toMatchObject({
      mysteryChestsLeft: 2,
      mysteryMeanCents: 1_500,
      mysteryTopCents: 2_000,
      mysteryTopLive: false,
    });
    expect(mystery.bountyByUser).toEqual({}); // activation retires every head
  });
});
