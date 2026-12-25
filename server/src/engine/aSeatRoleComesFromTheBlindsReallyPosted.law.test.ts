/**
 * LAW (PLO lead-24 worker seatorder24, 2026-12-22; bars: lane seatorder24/BARS.md, hashed before the code):
 * horseSeatRolesComeFromThePostedBlinds, and one source of seat roles (HorseSeatRoles.ts).
 *
 * The defect: with a dead small blind (TDA Rule 30) every reader that counted two seats from the button read the big
 * blind as the small blind and the first seat to act as the big blind.
 *
 * B1  off, and on in every hand with both blinds posted: every role reads exactly as before.
 * B2  on, over every set of 2-9 dealt seats on nine chairs and every pair of seats the last blinds can have held: each role
 *     is the one HandController POSTED (not a second formula). Off, the same check fails where the small blind is dead.
 * B5  the short-stack open-jam price reads the posts itself and is the same number on or off: nothing is corrected twice.
 * B6  bounded relative cost; no random number drawn by the seat source.
 * B7  no new walk from the button outside the shared source.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  horseSeatRoleReads,
  shortOpenJamPrizeRead,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HandController } from './HandController.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { deadButtonPositions } from './deadButton.js';
import { headsUpButtonSeat } from './headsUpButton.js';
import {
  DEAD_SMALL_BLIND_SLOT,
  deadSmallBlindRing,
  postedBlindSeatsOf,
  seatRing,
  withSeatRolesFromPostedBlinds,
} from './HorseSeatRoles.js';
import { tournamentPositionForSeat } from './HorseTournamentPreflop.js';
import { gtoV31Position } from './GtoDecisionContext.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { independentTournamentPosition } from './horseDecision/replay/independentQualification.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import {
  NO_BOUNTY,
  buildSpot as shortStackSpot,
  repositoryPayoutLadder,
  uid,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { HandConfig, SeatPlayer } from '../types.js';

const OPT = 'horseSeatRolesComeFromThePostedBlinds';
const RECEIPT = 'horse_seat_roles_from_posts_decided';
let BASE: Record<string, unknown> = {};
let ON: Record<string, unknown> = {};
beforeAll(async () => {
  enableBrainTelemetry();
  BASE = { ...(await productionDecideOpts()), telemetry: true, observeMind: false };
  delete BASE[OPT];
  ON = { ...BASE, [OPT]: true };
});

interface Dealt {
  seats: number[];
  gs: HorseGameStateV2;
  /** The seat HandController asks first. */
  first: number;
  dead: boolean;
  emptyButton: boolean;
}
/** The hand after one whose blinds sat at `last`, dealt by the engine's own controller. */
function dealt(seats: number[], last: { smallBlind: number; bigBlind: number }): Dealt {
  const rule = deadButtonPositions(seats, last);
  const button = rule ? rule.button : headsUpButtonSeat(seats, last.bigBlind)!;
  const players = seats.map(
    (seat) =>
      ({
        seat,
        user_id: `u${seat}`,
        username: `P${seat}`,
        stack: 10_000,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as unknown as SeatPlayer
  );
  const hand = new HandController(
    {
      tableId: 't1',
      handNumber: 2,
      gameVariant: 'nlh',
      smallBlind: 50,
      bigBlind: 100,
      ante: 100,
      bigBlindAnte: true,
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
      ...(rule ? { blindSeats: { smallBlind: rule.smallBlind, bigBlind: rule.bigBlind } } : {}),
    } as unknown as HandConfig,
    players,
    button
  );
  hand.start();
  const st = hand.getState();
  const gs = {
    stateSchemaVersion: 1,
    gameVariant: 'nlh',
    gameMode: 'tournament',
    stage: 'preflop',
    bigBlind: 100,
    smallBlind: 50,
    pot: st.pot,
    currentBet: st.currentBet,
    communityCards: [],
    dealerSeat: st.dealerSeat,
    blindSeats: hand.getBlindSeatsSnapshot(),
    dealtSeatIds: seats,
    players: st.players.map((p) => ({ ...p, cards: [] })),
    actionHistory: [],
  } as unknown as HorseGameStateV2;
  return {
    seats,
    gs,
    first: st.currentPlayerSeat!,
    dead: rule !== null && rule.smallBlind === null,
    emptyButton: !seats.includes(st.dealerSeat),
  };
}
const CHAIRS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
function* layouts(step = 1): Generator<Dealt> {
  let k = 0;
  for (let mask = 1; mask < 1 << CHAIRS.length; mask++) {
    const seats = CHAIRS.filter((_, i) => mask & (1 << i));
    if (seats.length < 2) continue;
    for (const smallBlind of CHAIRS)
      for (const bigBlind of CHAIRS)
        if (smallBlind !== bigBlind && k++ % step === 0)
          yield dealt(seats, { smallBlind, bigBlind });
  }
}
/** What the seats really are, from the chips on the table and the seat the controller asks first. */
function rolesProblem(d: Dealt, on: boolean): string | null {
  const { gs, seats } = d;
  const bet = (s: number) => gs.players.find((p) => p.seat === s)!.bet;
  const bb = seats.filter((s) => bet(s) === 100);
  const sb = seats.filter((s) => bet(s) === 50);
  if (bb.length !== 1 || sb.length !== (d.dead ? 0 : 1))
    return 'the controller did not post as expected';
  const reads = new Map(seats.map((s) => [s, horseSeatRoleReads(gs, s, on)]));
  const at = seats.indexOf(d.first);
  const order = [...seats.slice(at), ...seats.slice(0, at)];
  const flop = { ...gs, stage: 'flop', currentBet: 0 } as HorseGameStateV2;
  flop.players = gs.players.map((p) => ({ ...p, bet: 0 }));
  for (const [s, r] of reads) {
    const role = s === bb[0] ? 'bb' : s === sb[0] ? 'sb' : 'other';
    if ((r.position === 'bb') !== (role === 'bb') || (r.position === 'sb') !== (role === 'sb'))
      return `position ${s} ${r.position} is ${role}`;
    if ((r.behind === 0) !== (role === 'bb') || (r.behind === 1) !== (role === 'sb'))
      return `behind ${s} ${r.behind} is ${role}`;
    if (r.caller !== (role === 'other' ? 'open' : role))
      return `caller ${s} ${r.caller} is ${role}`;
    if ((r.atlas === 'BB') !== (role === 'bb') || (r.atlas === 'SB') !== (role === 'sb'))
      return `atlas ${s} ${r.atlas} is ${role}`;
    if (d.emptyButton && !d.dead) continue; // the acting order there is a known open gap, not this option's
    // on the flop: everybody after the seat, the big blind first where the small blind is dead
    const postflop =
      seats.length === 2
        ? [bb[0], sb[0]]
        : [...(d.dead ? [] : [sb[0]]), bb[0], ...order.filter((x) => x !== bb[0] && x !== sb[0])];
    const after = horseSeatRoleReads(flop, s, on).actsAfter.sort();
    const want = postflop
      .slice(postflop.indexOf(s) + 1)
      .map((x) => `u${x}`)
      .sort();
    if (after.join() !== want.join()) return `after ${s}: ${after} not ${want}`;
  }
  if (seats.length > 2) {
    const opener = reads.get(d.first)!;
    const others = seats.filter((s) => s !== bb[0] && s !== sb[0]);
    if (others.some((s) => reads.get(s)!.behind! > opener.behind!))
      return 'the opener is not first';
    const last = order.filter((s) => s !== bb[0] && s !== sb[0]).at(-1)!;
    if (
      reads.get(last)!.behind !== 2 ||
      reads.get(last)!.atlas !== 'BTN' ||
      reads.get(last)!.position !== 'late'
    )
      return `the last seat ${last} is not last`;
  }
  return null;
}

/** The same hand with its small-blind chair empty: nobody posts it, so the small blind is dead. */
function withoutTheSmallBlind(spec: RaiseDefenceSpotSpec) {
  const { gs } = buildRaiseDefenceSpot(spec);
  const sb = gs.blindSeats!.smallBlind!;
  const gone = gs.players.find((p) => p.seat === sb)!;
  gs.players = gs.players.filter((p) => p.seat !== sb);
  gs.dealtSeatIds = gs.players.map((p) => p.seat);
  gs.blindSeats = { smallBlind: null, bigBlind: gs.blindSeats!.bigBlind };
  gs.actionHistory = (gs.actionHistory ?? []).filter((a) => a.seat !== sb);
  gs.pot -= gone.totalInvested;
  if (Number.isFinite(gs.contestablePot))
    gs.contestablePot = gs.contestablePot! - gone.totalInvested;
  gs.pots = [
    {
      ...gs.pots![0]!,
      amount: gs.pot,
      eligiblePlayers: gs.pots![0]!.eligiblePlayers.filter((u) => u !== gone.user_id),
    },
  ];
  const t = gs.tournament as unknown as Record<string, unknown>;
  t.playersAtTable = gs.players.length;
  const prov = t.contextProvenance as { projection?: Record<string, unknown> } | undefined;
  if (prov?.projection) prov.projection.dealtSeatIds = [...gs.dealtSeatIds];
  return { gs, player: gs.players.find((p) => p.seat === spec.hero)! };
}
const STACKS = Object.fromEntries(CHAIRS.map((s) => [s, 24_000 + s * 400]));
const spot = (
  hero: number,
  heroCards: string,
  preflop: RaiseDefenceSpotSpec['preflop']
): RaiseDefenceSpotSpec => ({
  bb: 1_000,
  seats: [1, 2, 3, 4, 5, 6, 7, 8],
  dealer: 1,
  hero,
  heroCards,
  stacks: STACKS,
  preflop,
  ante: 'bba',
  playersLeft: 60,
  spotsPaid: 12,
});
const RANKS = 'AKQJT98765432';
const CLASSES = [...RANKS].flatMap((a, i) =>
  [...RANKS].map((b, j) => (i === j ? `${a}h${b}c` : i < j ? `${a}h${b}h` : `${b}h${a}c`))
);
function decide(
  s: { gs: HorseGameStateV2; player: SeatPlayer },
  opts: Record<string, unknown>,
  seed = 7
) {
  seedFastRandom(seed);
  HorseMind.reset();
  const r = withDecisionFireScope(() =>
    HorseLogic.decide(
      s.player,
      structuredClone(s.gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...opts,
        decisionTimeMs: BASE_DECISION_TIME_MS,
      } as never
    )
  );
  return { d: r.value, receipts: r.ruleReceipts.map((x) => x.receipt), next: fastRandom() };
}
const same = (a: ReturnType<typeof decide>, b: ReturnType<typeof decide>) =>
  a.d.action === b.d.action && a.d.amount === b.d.amount;

describe('LAW: a seat role comes from the blinds really posted', () => {
  it('ships dark, with its per-hand rule receipt', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[RECEIPT]).toBe(OPT);
  });

  it('B1, B2: every layout of two to nine seats, each role is what HandController posted; off is as before', () => {
    let hands = 0;
    const seen = { dead: 0, deadAndEmptyButton: 0, emptyButton: 0, headsUp: 0 };
    let wrongOff = 0;
    const wrongOn: string[] = [];
    const moved: string[] = [];
    for (const d of layouts()) {
      hands++;
      if (d.dead) seen.dead++;
      if (d.emptyButton && d.dead) seen.deadAndEmptyButton++;
      if (d.emptyButton && !d.dead) seen.emptyButton++;
      if (d.seats.length === 2) seen.headsUp++;
      const on = rolesProblem(d, true);
      if (on)
        wrongOn.push(
          `${d.seats} button ${d.gs.dealerSeat} ${JSON.stringify(d.gs.blindSeats)}: ${on}`
        );
      const off = rolesProblem(d, false);
      if (off) {
        if (d.dead) wrongOff++;
        else moved.push(`${d.seats}: ${off}`);
      }
      if (!d.dead)
        for (const s of d.seats)
          if (
            JSON.stringify(horseSeatRoleReads(d.gs, s, true)) !==
            JSON.stringify(horseSeatRoleReads(d.gs, s, false))
          )
            moved.push(`${d.seats} seat ${s} moved without a dead small blind`);
    }
    expect(wrongOn.slice(0, 5)).toEqual([]);
    expect(moved.slice(0, 5)).toEqual([]);
    expect(hands).toBe(502 * 72);
    // the check can fail: off, every hand with a dead small blind is misread
    expect(seen.dead).toBeGreaterThan(5_000);
    expect(wrongOff).toBe(seen.dead);
    expect(seen.deadAndEmptyButton).toBeGreaterThan(500);
    expect(seen.emptyButton).toBeGreaterThan(1_000);
    expect(seen.headsUp).toBe(36 * 72);
  }, 120_000);

  it('B2: the solver labels, the attribution receipt and the independent replay agree with the ring', () => {
    for (const d of layouts(7)) {
      const posted = d.dead ? d.gs.blindSeats! : undefined;
      for (const seat of d.seats) {
        const atlas = tournamentPositionForSeat(seat, d.gs.dealerSeat, d.seats, posted);
        expect(
          independentTournamentPosition(seat, d.gs.dealerSeat, d.seats, posted?.bigBlind)
        ).toBe(atlas);
        const v31 = gtoV31Position({
          seat,
          dealerSeat: d.gs.dealerSeat,
          players: d.gs.players,
          dealtSeatIds: d.seats,
          posted,
        });
        if (v31) expect(v31.position).toBe(atlas);
        if (v31 && d.dead) expect(v31.tableSize).toBe(d.seats.length + 1);
      }
    }
  }, 120_000);

  it('the ring: a sat-out seat keeps its place, unknown or missing posts read the button, never fewer than three', () => {
    const lone = { smallBlind: null, bigBlind: 5 };
    expect(deadSmallBlindRing(lone, [2, 5, 7, 9])).toEqual([DEAD_SMALL_BLIND_SLOT, 5, 7, 9, 2]);
    expect(seatRing(2, [2, 5, 7, 9], lone)).toEqual([DEAD_SMALL_BLIND_SLOT, 5, 7, 9, 2]);
    expect(seatRing(2, [2, 5, 7, 9])).toEqual([5, 7, 9, 2]);
    expect(deadSmallBlindRing({ smallBlind: 2, bigBlind: 5 }, [2, 5, 7])).toBeNull();
    expect(deadSmallBlindRing(null, [2, 5, 7])).toBeNull();
    expect(deadSmallBlindRing(undefined, [2, 5, 7])).toBeNull();
    expect(deadSmallBlindRing(lone, [5, 7])).toBeNull();
    expect(deadSmallBlindRing({ smallBlind: null, bigBlind: 4 }, [2, 5, 7])).toBeNull();
    expect(postedBlindSeatsOf({ dealerSeat: 2 }, [2, 5, 7])).toEqual({
      smallBlind: 5,
      bigBlind: 7,
    });
    expect(postedBlindSeatsOf({ dealerSeat: 2 }, [2, 7])).toEqual({ smallBlind: 2, bigBlind: 7 });
    const d = dealt([2, 5, 7, 9], { smallBlind: 2, bigBlind: 4 });
    expect(d.gs.blindSeats).toEqual(lone);
    const away = {
      ...d.gs,
      players: d.gs.players.map((p) => ({ ...p, is_sitting_out: p.seat === 7 })),
    };
    for (const s of [2, 5, 9])
      expect(horseSeatRoleReads(away as never, s, true).behind).toBe(
        horseSeatRoleReads(d.gs, s, true).behind
      );
  });

  it('B1, B3: with both blinds posted no decision moves; with a dead small blind the big blind defends more, the first seat opens less', () => {
    const lines: Array<[string, number, RaiseDefenceSpotSpec['preflop'], (a: string) => boolean]> =
      [
        [
          'big blind',
          3,
          [
            [4, 'fold', 0],
            [5, 'fold', 0],
            [6, 'fold', 0],
            [7, 'raise', 2_200],
            [8, 'fold', 0],
            [1, 'fold', 0],
          ],
          (a) => a !== 'fold',
        ],
        ['first seat', 4, [], (a) => a === 'raise' || a === 'all_in'],
      ];
    const rate: Record<string, { on: number; off: number; changed: number; refusedAsOff: number }> =
      {};
    for (const [name, hero, preflop, plays] of lines) {
      const r = (rate[name] = { on: 0, off: 0, changed: 0, refusedAsOff: 0 });
      CLASSES.forEach((hand, i) => {
        const alive =
          name === 'big blind' ? ([...preflop, [2, 'fold', 0]] as typeof preflop) : preflop;
        if (i % 4 === 0) {
          const whole = buildRaiseDefenceSpot(spot(hero, hand, alive));
          const a = decide(whole, BASE);
          const b = decide(whole, ON);
          expect(same(a, b)).toBe(true);
          expect(b.next).toBe(a.next); // not one more random number
          expect(b.receipts).not.toContain(RECEIPT);
        }
        const dead = withoutTheSmallBlind(spot(hero, hand, alive));
        const off = decide(dead, BASE);
        const absent = decide(dead, { ...BASE, [OPT]: false });
        const on = decide(dead, ON);
        expect(same(off, absent)).toBe(true);
        expect(off.receipts).not.toContain(RECEIPT);
        expect(on.receipts).toContain(RECEIPT);
        // the attribution the live client checks before it accepts the decision
        for (const [x, opts] of [
          [off, BASE],
          [on, ON],
        ] as const)
          expect(
            horsePhase6AttributionMismatch(x.d, {
              gameState: dead.gs,
              player: dead.player,
              opts,
            } as never)
          ).toBeNull();
        expect(on.d.policyFallback).toBeUndefined();
        // and that check reads the option: judged as if the roles came from the button, the receipt is refused
        if (
          horsePhase6AttributionMismatch(on.d, {
            gameState: dead.gs,
            player: dead.player,
            opts: BASE,
          } as never) !== null
        )
          r.refusedAsOff++;
        if (plays(on.d.action)) r.on++;
        if (plays(off.d.action)) r.off++;
        if (!same(on, off)) r.changed++;
      });
    }
    expect(rate['big blind']!.changed).toBeGreaterThan(10);
    expect(rate['big blind']!.on).toBeGreaterThan(rate['big blind']!.off);
    expect(rate['big blind']!.refusedAsOff).toBeGreaterThan(100);
    expect(rate['first seat']!.changed).toBeGreaterThan(5);
    expect(rate['first seat']!.on).toBeLessThan(rate['first seat']!.off);
  }, 240_000);

  it('B3: the same hand plays the same whether the small blind posted and folded or was dead', () => {
    const late: RaiseDefenceSpotSpec['preflop'] = [
      [4, 'fold', 0],
      [5, 'fold', 0],
      [6, 'fold', 0],
      [7, 'fold', 0],
      [8, 'raise', 2_200],
      [1, 'fold', 0],
      [2, 'fold', 0],
    ];
    const early: RaiseDefenceSpotSpec['preflop'] = [
      [4, 'raise', 2_200],
      [5, 'fold', 0],
      [6, 'fold', 0],
      [7, 'fold', 0],
      [8, 'fold', 0],
      [1, 'fold', 0],
      [2, 'fold', 0],
    ];
    const combos = (hand: string) => (hand[1] === hand[3] ? 4 : hand[0] === hand[2] ? 6 : 12);
    let misread = 0;
    for (const depth of [30, 45])
      for (const [hero, preflop, plays] of [
        [3, late, (a: string) => a !== 'fold'],
        [3, early, (a: string) => a !== 'fold'],
        [4, [], (a: string) => a === 'raise' || a === 'all_in'],
      ] as const) {
        const share = { posted: 0, on: 0, off: 0 };
        for (const hand of CLASSES) {
          const spec = {
            ...spot(hero, hand, preflop),
            stacks: Object.fromEntries(CHAIRS.map((c) => [c, depth * 1_000 + c * 50])),
          };
          const dead = withoutTheSmallBlind(spec);
          const w = combos(hand) / 13.26;
          if (plays(decide(buildRaiseDefenceSpot(spec), BASE).d.action)) share.posted += w;
          if (plays(decide(dead, ON).d.action)) share.on += w;
          if (plays(decide(dead, BASE).d.action)) share.off += w;
        }
        expect(Math.abs(share.on - share.posted), JSON.stringify(share)).toBeLessThanOrEqual(2);
        if (Math.abs(share.off - share.posted) > 5) misread++;
      }
    expect(misread).toBe(6); // off, every one of them is misread by more than five points
  }, 240_000);

  it('B5: the short-stack open-jam price is the same number whichever way the roles are read', () => {
    let priced = 0;
    for (const hand of ['K9o', 'A5o', 'JTo', '55', 'Q8s']) {
      const stacks = {
        1: 74_332,
        2: 69_856,
        3: 310_173,
        4: 126_232,
        5: 124_308,
        6: 48_000,
        7: 191_640,
        9: 342_381,
      };
      const remote = [900_000, 30_000, 25_000, 41_000, 22_000];
      const byUser = Object.fromEntries([
        ...Object.entries(stacks).map(([s, v]) => [uid(Number(s)), v]),
        ...remote.map((v, i) => [`remote-${i}`, v]),
      ]);
      const { gs, hero } = shortStackSpot({
        stacks,
        hand,
        tournament: {
          ...NO_BOUNTY,
          playersLeft: 13,
          spotsPaid: 12,
          inMoney: false,
          finalTable: false,
          nearBubble: true,
          payoutPct: repositoryPayoutLadder(86),
          stacks: Object.values(byUser),
          stackByUser: byUser,
          contextStatus: 'complete',
        },
        gs: { blindSeats: { smallBlind: null, bigBlind: 9 } },
      });
      const read = (on: boolean) =>
        withSeatRolesFromPostedBlinds(on, () => shortOpenJamPrizeRead(gs, hero, ON as never));
      if (read(true)) priced++;
      expect(read(true)).toEqual(read(false));
    }
    expect(priced).toBeGreaterThan(0);
  });

  it('B6: a decision costs what it cost', () => {
    const line: RaiseDefenceSpotSpec['preflop'] = [
      [4, 'raise', 2_200],
      [5, 'fold', 0],
      [6, 'fold', 0],
      [7, 'fold', 0],
      [8, 'fold', 0],
      [1, 'fold', 0],
      [2, 'fold', 0],
    ];
    const cost = (s: { gs: HorseGameStateV2; player: SeatPlayer }) =>
      measureRelativeCost(
        () => {
          for (let i = 0; i < 60; i++) decide(s, ON);
        },
        () => {
          for (let i = 0; i < 60; i++) decide(s, BASE);
        }
      ).ratio;
    // a hand that keeps its answer, so both sides run the same rules: only the reading of the posts differs
    const posted = cost(buildRaiseDefenceSpot(spot(3, 'AhAc', line)));
    const dead = cost(withoutTheSmallBlind(spot(3, '7h2c', line)));
    console.info(`seat roles: relative cost ${posted.toFixed(3)} posted, ${dead.toFixed(3)} dead`);
    expect(posted).toBeLessThan(1.3);
    expect(dead).toBeLessThan(1.3);
  }, 120_000);
});

/**
 * B7. Every place in the engine that anchors seat arithmetic on the button, counted by file. A new one is refused:
 * read a role from HorseSeatRoles.seatRing (with gs.blindSeats), and only an ACTING ORDER of a later street may count
 * from the button. Lower a count when a walk is removed; raising one needs the reason in this list.
 */
const BUTTON = String.raw`(?:\w+[.!?]*\.)*(?:dealerSeat|dealer_seat|buttonSeat|button_seat|dealer|button|btn|dealerPosition)`;
const WALKS = [
  // next seat after the button: s > dealer, seat - dealer, cur = dealer, after(dealer), nextOccupiedSeat(dealer
  new RegExp(String.raw`(?:<=?|(?<!=)>=?|-|\+)\s*\(?${BUTTON}\b(?!\s*[({])`),
  new RegExp(String.raw`\b(?:let|var)\s+\w+(?:\s*:\s*number)?\s*=\s*${BUTTON}\b`),
  new RegExp(
    String.raw`\b(?:after\w*|next\w*|clockwise\w*|\w*[oO]rder\w*|\w*[rR]ing)\(\s*(?:\w+\s*,\s*)?${BUTTON}\b`
  ),
  new RegExp(String.raw`(?:indexOf|=>\s*\w+(?:\.\w+)?\s*===)\s*\(?\s*${BUTTON}\b`),
];
export function buttonWalks(source: string): number {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g, "''");
  return code.split('\n').filter((l) => WALKS.some((w) => w.test(l))).length;
}
const CENSUS = JSON.parse(
  readFileSync(new URL('./seatRoleButtonWalks.census.json', import.meta.url), 'utf8')
) as { files: Record<string, { walks: number; why: string }> };

describe('LAW: no new walk from the button outside the shared source', () => {
  const SRC = resolve(__dirname, '..');
  const found: Record<string, number> = {};
  const read = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) read(path);
      else if (/\.ts$/.test(e.name) && !/\.test\.ts$|test-support|\.d\.ts$/i.test(e.name)) {
        const n = buttonWalks(readFileSync(path, 'utf8'));
        if (n > 0) found[relative(SRC, path)] = n;
      }
    }
  };
  read(SRC);

  it('every counted walk is on the list with its reason, and none was added', () => {
    const problems: string[] = [];
    for (const [file, n] of Object.entries(found)) {
      const listed = CENSUS.files[file];
      if (!listed)
        problems.push(`${file}: ${n} new walk(s) from the button: use HorseSeatRoles.seatRing`);
      else if (n > listed.walks)
        problems.push(`${file}: ${n} walks from the button, ${listed.walks} listed`);
      else if (n < listed.walks) problems.push(`${file}: lower its count to ${n}`);
    }
    for (const file of Object.keys(CENSUS.files))
      if (!(file in found)) problems.push(`${file}: remove it`);
    expect(problems).toEqual([]);
    for (const [file, { why }] of Object.entries(CENSUS.files))
      expect(why.length, file).toBeGreaterThan(20);
  });

  it('the count sees a new walk (the shapes that were wrong)', () => {
    for (const walk of [
      'let cur = dealerSeat;',
      'let cursor = gs.dealerSeat;',
      'const sb = seats.find((s) => s > gs.dealerSeat) ?? seats[0];',
      'firstSeat = afterSeat(gs.dealerSeat, 3);',
      'const di = seats.indexOf(gs.dealerSeat);',
      'const button = seats.findIndex((p) => p.seat === gs.dealerSeat);',
      'const d = seat - (gs.dealerSeat ?? 0);',
      'const order = clockwiseOrder(seats, args.dealerSeat);',
    ])
      expect(buttonWalks(walk), walk).toBe(1);
    expect(buttonWalks('// let cur = dealerSeat;\nconst x = { dealerSeat: gs.dealerSeat };')).toBe(
      0
    );
  });
});
