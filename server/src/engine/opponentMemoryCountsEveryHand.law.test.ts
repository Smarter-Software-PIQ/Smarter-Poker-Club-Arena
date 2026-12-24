/**
 * LAW: WHAT A HORSE REMEMBERS OF A PLAYER DOES NOT DEPEND ON WHO ELSE WAS DEALT IN (opponentMemoryCountsEveryHand,
 * default OFF, read `=== true`; adapt26 2026-12-22; docs/horse-option-authority.d/opponentMemoryCountsEveryHand.md).
 *  A. THE BET RECORD. The boot record plus the every-hand layer is, cell by cell, the record of a learner fed every hand;
 *     a player whose hands all had a person in them reads exactly what he reads today; a hand is never counted twice, and
 *     a hand outside the window, a tournament or another game adds nothing; without the frame the layer is not read.
 *  B. THE STYLE REFERENCE counts a hand with no person exactly as it counts one with a person, only once armed, only once
 *     per hand, and is read only by a decision with the option on.
 *  C. THE LOAD runs only while the option is on: off, the arming reads nothing. On, it asks for hands with no person,
 *     Hold'em cash hands that reached the turn for the record, pages by keyset, ends at its budget, and never throws.
 *  D. A DECISION: a fold against a bettor whose shown bluffs came in hands with no person becomes a call with the option
 *     on, with its per-hand receipt; off it stays a fold.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../services/supabase.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  supabase: { from: mock.from },
}));

import { HorseMind } from './HorseMind.js';
import { emptyStreetAggression } from './HorseOpponentStyle.js';
import {
  HOLDEM_BET_READ_EVERY_HAND_MAX_HANDS,
  holdemBetReadEveryHandBuilder,
  holdemBetReadEveryHandReady,
  holdemBetReadEveryHandWindow,
  holdemBetReadFreqOf,
  holdemBetReadLearn,
  holdemBetReadNewStore,
  holdemBetReadOf,
  holdemBetReadReset,
  holdemBetReadTurnOf,
  holdemBetReadUseStore,
  holdemBetReadWithEveryHand,
} from './HorseHoldemBetRead.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from './HorseComplaintReplay.js';
import {
  decide,
  flopRaise,
  install,
  VILLAIN,
  VILLAINS,
} from './HorseOpponentStyle.contexts.test-support.js';
import { EveryHandMemoryArming } from './horseDecision/everyHandMemoryArming.js';
import {
  EVERY_HAND_REFERENCE_MAX_HANDS,
  loadEveryHandMemory,
} from '../services/HorseEveryHandBoot.js';

const OPTION = 'opponentMemoryCountsEveryHand';
const NOW = Date.UTC(2026, 11, 22, 18);
const HOUR = 3_600_000;
const WINDOW = { sinceMs: NOW - 72 * HOUR, throughMs: NOW };
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';
const BOARD = ['Ahearts', 'Kdiamonds', '9clubs', '8spades', '3diamonds'];
const AIR = ['7hearts', '6hearts'];
const NUTS = ['Aspades', 'Aclubs'];
const CATCHER = ['Kclubs', 'Qclubs'];

const act = (u: string, stage: string, action: string, amount = 0) => ({
  userId: u,
  stage,
  action,
  amount,
  origin: 'horse_policy',
});
/** Heads-up: `bettor` stabs the turn (when `turn`) and bets the river; `caller` calls. */
function betHand(
  key: string,
  bettor: string,
  caller: string,
  o: { cards?: string[]; mucked?: boolean; bet?: number; turn?: boolean; atMs?: number } = {}
) {
  const bet = o.bet ?? 3;
  return {
    handKey: key,
    variant: 'nlh',
    mode: 'cash' as const,
    actions: [
      act(bettor, 'preflop', 'sb', 1),
      act(caller, 'preflop', 'bb', 2),
      act(bettor, 'preflop', 'call', 1),
      act(caller, 'preflop', 'check'),
      act(caller, 'flop', 'check'),
      act(bettor, 'flop', 'check'),
      act(caller, 'turn', 'check'),
      ...(o.turn
        ? [act(bettor, 'turn', 'bet', 2), act(caller, 'turn', 'call', 2)]
        : [act(bettor, 'turn', 'check')]),
      act(caller, 'river', 'check'),
      act(bettor, 'river', 'bet', bet),
      act(caller, 'river', 'call', bet),
    ],
    board: BOARD,
    shown: new Map<string, unknown[]>([
      ...(o.mucked ? [] : [[bettor, o.cards ?? AIR] as [string, string[]]]),
      [caller, CATCHER],
    ]),
    showdown: [
      { user_id: bettor, mucked: o.mucked === true },
      { user_id: caller, mucked: false },
    ],
    boardCount: 1,
    handTimestampMs: o.atMs ?? NOW - HOUR,
  };
}
/** Everything the record says of a player, at every line and size it is read by. */
const everything = (u: string) => ({
  river: (['b', 'c', 'x'] as const).flatMap((l) =>
    [0.3, 0.55, 0.9, 1.5].map((r) => holdemBetReadOf(u, l, r))
  ),
  turn: [0.3, 0.55, 0.9, 1.5].map((r) => holdemBetReadTurnOf(u, r)),
  freq: holdemBetReadFreqOf(u),
});

afterEach(() => {
  HorseMind.reset();
  holdemBetReadReset();
  mock.from.mockReset();
});

describe('A. the bet record is the record of every hand', () => {
  const person = 'dddddddd-0000-4000-8000-000000000004';
  // hands a person was dealt into (what the boot rebuild reads), and the rest of the same window
  const withPerson = [
    betHand('t1:1', person, A, { cards: NUTS }),
    betHand('t1:2', A, person, { bet: 4, turn: true }),
    betHand('t1:3', person, B, { mucked: true, bet: 1 }),
  ];
  const without = [
    ...Array.from({ length: 9 }, (_, i) =>
      betHand(`t2:${i}`, i % 3 ? A : B, i % 3 ? B : A, {
        cards: i % 2 ? AIR : NUTS,
        bet: 1 + (i % 6),
        turn: i % 2 === 0,
        mucked: i === 4,
      })
    ),
    betHand('t2:9', C, A),
  ];

  it('boot record + layer = a learner fed every hand; a person reads what he reads today', () => {
    const before = holdemBetReadUseStore(holdemBetReadNewStore());
    try {
      for (const h of [...withPerson, ...without])
        expect(holdemBetReadLearn(h as never)).toBe(true);
      const all = Object.fromEntries([A, B, C, person].map((u) => [u, everything(u)]));
      holdemBetReadUseStore(holdemBetReadNewStore());
      for (const h of withPerson) holdemBetReadLearn(h as never);
      const today = Object.fromEntries([A, B, C, person].map((u) => [u, everything(u)]));
      const b = holdemBetReadEveryHandBuilder(WINDOW);
      // the boot hands are offered too (a hand both reads return): learned once
      expect(b.add([...withPerson, ...without] as never)).toBe(without.length);
      expect(b.add(without as never)).toBe(0);
      // until it is committed, and outside the frame, nothing changes
      expect(holdemBetReadEveryHandReady()).toBe(false);
      expect(b.commit()).toBe(without.length);
      expect(holdemBetReadEveryHandWindow()).toEqual({ ...WINDOW, hands: without.length });
      for (const u of [A, B, C, person]) expect(everything(u)).toEqual(today[u]);
      expect(everything(C).river.every((r) => r === null)).toBe(true);
      holdemBetReadWithEveryHand(false, () => expect(everything(A)).toEqual(today[A]));
      holdemBetReadWithEveryHand(true, () => {
        for (const u of [A, B, C, person]) expect(everything(u)).toEqual(all[u]);
        expect(everything(person)).toEqual(today[person]);
        expect(everything(A)).not.toEqual(today[A]);
      });
      expect(everything(A)).toEqual(today[A]);
      // a tournament read never meets the cash layer
      holdemBetReadWithEveryHand(true, () =>
        expect(holdemBetReadOf(A, 'x', 0.75, 'tournament')).toBeNull()
      );
    } finally {
      holdemBetReadUseStore(before);
    }
  });

  it('only this window, this game and this store: anything else adds nothing', () => {
    const before = holdemBetReadUseStore(holdemBetReadNewStore());
    try {
      const b = holdemBetReadEveryHandBuilder(WINDOW);
      const refused = [
        betHand('x:1', A, B, { atMs: WINDOW.sinceMs }),
        betHand('x:2', A, B, { atMs: NOW + 1 }),
        { ...betHand('x:3', A, B), mode: 'tournament' },
        { ...betHand('x:4', A, B), variant: 'plo4' },
        { ...betHand('x:5', A, B), bombPot: true },
        { ...betHand('x:6', A, B), boardCount: 2 },
        { ...betHand('x:7', A, B), handKey: '' },
      ];
      expect(b.add(refused as never)).toBe(0);
      expect(b.add([betHand('x:8', A, B, { atMs: NOW })] as never)).toBe(1);
      // the store the layer was built for is gone: it belongs to no store
      holdemBetReadReset();
      expect(b.commit()).toBeNull();
      expect(holdemBetReadEveryHandReady()).toBe(false);
      const c = holdemBetReadEveryHandBuilder(WINDOW);
      c.add([betHand('x:9', A, B)] as never);
      c.commit();
      expect(holdemBetReadEveryHandReady()).toBe(true);
      const other = holdemBetReadUseStore(holdemBetReadNewStore());
      holdemBetReadWithEveryHand(true, () => expect(holdemBetReadOf(A, 'x', 0.75)).toBeNull());
      holdemBetReadUseStore(other);
      holdemBetReadWithEveryHand(true, () => expect(holdemBetReadOf(A, 'x', 0.75)).not.toBeNull());
    } finally {
      holdemBetReadUseStore(before);
    }
  });
});

describe('B. the style reference counts every hand by one rule', () => {
  const horse = (n: number) => `eeeeeeee-0000-4000-8000-${String(n).padStart(12, '0')}`;
  /** A flop bet by `player`; a Horse raises it one time in `every`, else calls. */
  const flopHand = (player: string, n: number, every: number) => [
    { ...act(player, 'flop', 'bet', 4), origin: 'player', timestamp: NOW + n },
    n % every === 0
      ? { ...act(horse(n % 6), 'flop', 'raise', 12), isFullRaise: true, timestamp: NOW + n }
      : { ...act(horse(n % 6), 'flop', 'call', 4), timestamp: NOW + n },
  ];
  const complete = (n: number, hasPerson: boolean, every = 10, speed?: 'table' | 'lightning') =>
    HorseMind.observeHandComplete(
      `s:${n}`,
      flopHand(A, n, every) as never,
      2,
      null,
      'holdem:full',
      false,
      { variant: 'nlh', boardCount: 1 } as never,
      undefined,
      'cash',
      hasPerson,
      speed
    );
  type Other = { pooled: Map<string, unknown>; lightning: Map<string, unknown> } | null;
  const other = () =>
    (HorseMind as unknown as { styleReferenceOtherHands: Other }).styleReferenceOtherHands;

  it('not armed: nothing is kept. Armed: the same counts, whoever was dealt in, once a hand', () => {
    for (let n = 0; n < 40; n++) complete(n, false);
    expect(other()).toBeNull();
    expect(HorseMind.styleHorseReferenceOf('nlh', 'cash', 'full')).toBeNull();
    HorseMind.reset();
    for (let n = 0; n < 40; n++) complete(n, true);
    const person = HorseMind.styleHorseReferenceOf('nlh', 'cash', 'full');
    expect(person!.flop.raiseOpps).toBe(40);
    HorseMind.reset();
    HorseMind.armEveryHandStyleReference();
    for (let n = 0; n < 40; n++) complete(n, false, 10, n < 10 ? 'lightning' : 'table');
    expect(other()!.pooled.get('nlh|cash|full')).toEqual(person);
    expect(
      (other()!.lightning.get('nlh|cash|full') as { flop: { raiseOpps: number } }).flop.raiseOpps
    ).toBe(10);
    // the boot read returning a hand the live learner filed: once
    expect(
      HorseMind.learnEveryHandStyleReference(
        's:3',
        flopHand(A, 3, 10) as never,
        'nlh',
        'cash',
        'full',
        false
      )
    ).toBe(false);
    // today's reference never holds them
    expect(HorseMind.styleHorseReferenceOf('nlh', 'cash', 'full')).toBeNull();
    // a sandbox (another worker's hand, a private observer) files nothing
    HorseMind.runInSandbox(HorseMind.createSandbox(), () => complete(99, false));
    expect(other()!.pooled.get('nlh|cash|full')).toEqual(person);
  });

  it('raise respect has a reference where no person ever played, only once every hand counts and the option is on', () => {
    const spot = flopRaise('cash', 'deep');
    install(VILLAINS.grinder!, 'cash');
    HorseMind.importPostReleaseObservations([
      {
        user_id: VILLAIN,
        variant: 'nlh',
        mode: 'cash',
        size: 'full',
        opportunities: { foldToBet: 120, riverCall: 120, foldTo3Bet: 120, betCheckedTo: 120 },
      },
    ]);
    const aggression = emptyStreetAggression();
    aggression.flop = { aggr: 60, passive: 100, raiseOpps: 110, raises: 4 };
    HorseMind.importStyleAggression([
      { user_id: VILLAIN, variant: 'nlh', mode: 'cash', size: 'full', aggression },
    ]);
    const engaged = (options: Record<string, boolean>) =>
      decide(spot, { styleRaiseRespect: true, ...options }).fires;
    HorseMind.armEveryHandStyleReference();
    expect(engaged({ [OPTION]: true }).style_raise_respect_seen ?? 0).toBe(0);
    for (let n = 0; n < 1000; n++) complete(n, false);
    expect(engaged({}).style_raise_respect_seen ?? 0).toBe(0);
    expect(engaged({ [OPTION]: false }).style_raise_respect_seen ?? 0).toBe(0);
    const on = engaged({ [OPTION]: true });
    expect(on.style_raise_respect_seen).toBeGreaterThan(0);
    expect(on.opponent_memory_every_hand_reference_read).toBeGreaterThan(0);
  });
});

describe('C. the load', () => {
  const hex = (n: number, w: number) => n.toString(16).padStart(w, '0');
  const rowOf = (i: number) => {
    const h = betHand(`k`, i % 2 ? A : B, i % 2 ? B : A);
    return {
      id: `${hex(i + 1, 8)}-0000-4000-8000-${hex(i + 1, 12)}`,
      created_at: new Date(NOW - i * 60_000).toISOString(),
      table_id: `${hex((i % 13) + 1, 8)}-0000-4000-8000-000000000000`,
      hand_number: 10_000 - i,
      tournament_id: null,
      game_variant: 'nlh',
      players: [{ userId: A }, { userId: B }],
      actions: h.actions,
      big_blind: 2,
      showdown: h.showdown,
      hole_cards: Object.fromEntries(h.shown),
      community_cards: BOARD,
      community_cards2: null,
      bomb_pot: null,
      horse_exploit_dealt_count: 2,
      public_memory_domain: null,
    };
  };
  const ROWS = Array.from({ length: 1500 }, (_, i) => rowOf(i));
  function source(over: { fail?: boolean; failFirst?: number; shuffled?: boolean } = {}) {
    const log: unknown[][] = [];
    mock.from.mockImplementation((table: string) => {
      const calls: unknown[] = [['from', table]];
      log.push(calls);
      let limit = 1000;
      let cursor: string | null = null;
      const b: Record<string, unknown> = {};
      for (const name of ['select', 'is', 'eq', 'not', 'gt', 'lte', 'order', 'or', 'limit'])
        b[name] = (...args: unknown[]) => {
          calls.push([name, ...args]);
          if (name === 'limit') limit = Number(args[0]);
          if (name === 'or') cursor = /created_at\.lt\.([^,]+),/.exec(String(args[0]))![1]!;
          return b;
        };
      b.then = (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => {
        const pool = cursor ? ROWS.filter((r) => r.created_at < cursor!) : ROWS;
        const page = pool.slice(0, limit);
        return Promise.resolve(
          over.fail || (over.failFirst ?? 0) >= log.length
            ? { data: null, error: { message: 'down' } }
            : { data: over.shuffled ? [...page].reverse() : page, error: null }
        ).then(ok, no);
      };
      return b;
    });
    return log;
  }

  it('off: the arming reads nothing, at boot and after; on: it loads once, armed first', async () => {
    const order: string[] = [];
    const make = () =>
      new EveryHandMemoryArming(
        () => order.push('arm'),
        async () => order.push('load')
      );
    await make().bootLoad(); // no probe
    await make()
      .useSwitchProbe(() => false)
      .bootLoad();
    await make()
      .useSwitchProbe(() => {
        throw new Error('unreadable');
      })
      .bootLoad();
    expect(order).toEqual([]);
    const on = make().useSwitchProbe(() => true);
    await on.bootLoad();
    await Promise.all([on.start(), on.bootLoad()]);
    expect(order).toEqual(['arm', 'load']);
    let failed = 0;
    await new EveryHandMemoryArming(
      () => {},
      () => Promise.reject(new Error('x')),
      () => failed++
    ).start();
    expect(failed).toBe(1);
  });

  it('asks for hands with no person; the record gets every page; the layer is ready', async () => {
    HorseMind.armEveryHandStyleReference();
    const log = source();
    const out = await loadEveryHandMemory(NOW);
    expect(out.bets).toEqual({ rows: 1500, pages: 2, learned: 1500, stopped: null });
    expect(out.reference).toMatchObject({ rows: 1500, pages: 2, learned: 1500, stopped: null });
    expect(holdemBetReadEveryHandReady()).toBe(true);
    expect(log).toHaveLength(4);
    for (const q of log) {
      expect(q).toContainEqual(['from', 'hand_history']);
      expect(q).toContainEqual(['is', 'has_human', false]);
      expect(q).toContainEqual(['order', 'id', { ascending: false }]);
    }
    for (const q of log.slice(0, 2)) {
      expect(q).toContainEqual(['eq', 'game_variant', 'nlh']);
      expect(q).toContainEqual(['is', 'tournament_id', null]);
      expect(q).toContainEqual(['not', 'community_cards->>3', 'is', null]);
    }
    // the reference read carries no holdings
    for (const q of log.slice(2)) expect(JSON.stringify(q)).not.toMatch(/hole_cards/);
    holdemBetReadWithEveryHand(true, () =>
      expect(holdemBetReadOf(A, 'x', 0.75)).toEqual([0, 0, 0, 0, 0, 750])
    );
    expect(HOLDEM_BET_READ_EVERY_HAND_MAX_HANDS).toBe(20_000);
    expect(EVERY_HAND_REFERENCE_MAX_HANDS).toBe(12_000);
  });

  it('stops at the budget with what it read; a failed or disordered read ends it; it never throws', async () => {
    let t = 0;
    source();
    const slow = await loadEveryHandMemory(NOW, 60_000, () => (t += 40_000));
    expect(slow.bets).toMatchObject({ pages: 1, learned: 1000, stopped: 'budget' });
    expect(slow.reference).toMatchObject({ pages: 0, stopped: 'budget' });
    expect(holdemBetReadEveryHandReady()).toBe(true);
    // one refused page is asked again; a database that stays down ends the read
    source({ failFirst: 1 });
    expect((await loadEveryHandMemory(NOW)).bets).toMatchObject({ rows: 1500, stopped: null });
    source({ fail: true });
    expect((await loadEveryHandMemory(NOW)).bets.stopped).toBe('query');
    source({ shuffled: true });
    expect((await loadEveryHandMemory(NOW)).bets.stopped).toBe('page');
    mock.from.mockImplementation(() => {
      throw new Error('no client');
    });
    expect((await loadEveryHandMemory(NOW)).reference.stopped).toBe('query');
  });
});

describe('D. the decision', () => {
  const FIX = JSON.parse(
    readFileSync(
      new URL('./HorseHoldemRiverFacingBetPriorIsPeopleMeasured.fixture.json', import.meta.url),
      'utf8'
    )
  ) as {
    nodes: Array<{ hand: ExtractedHand; ord: number; expect: string }>;
    productionOpts: Record<string, unknown>;
  };
  const SEEDS = [1, 7, 42];
  const prof = replayProfiles('cash')[0];

  it('shown bluffs in hands with no person turn the fold into a call, with the receipt; off it folds', () => {
    let changed = 0;
    for (const n of FIX.nodes.filter((x) => x.expect === 'record_call')) {
      const action = n.hand.actions.find((a) => a.ord === n.ord) as ComplaintAction;
      const st = stateAt(n.hand, action);
      const opp = (
        st.gs.players as Array<{ seat: number; user_id: string; is_folded?: boolean }>
      ).find((p) => p.seat !== action.seat && !p.is_folded)!;
      const before = holdemBetReadUseStore(holdemBetReadNewStore());
      try {
        const b = holdemBetReadEveryHandBuilder(WINDOW);
        const hands = [1, 2, 3, 5].flatMap((bet) =>
          [false, true].flatMap((turn) =>
            Array.from({ length: 24 }, (_, i) =>
              betHand(`d:${bet}:${turn}:${i}`, opp.user_id, C, { bet: turn ? bet * 2 : bet, turn })
            )
          )
        );
        expect(b.add(hands as never)).toBe(hands.length);
        b.commit();
        const opts = {
          ...FIX.productionOpts,
          holdemRiverFacingBetPriorIsPeopleMeasured: true,
          mind: true,
          observeMind: false,
        };
        for (const v of [undefined, false, 1, 'true'])
          expect(replayAt(st, prof, SEEDS, { ...opts, [OPTION]: v }).kinds).toEqual({
            fold: SEEDS.length,
          });
        const on = replayAt(st, prof, SEEDS, { ...opts, [OPTION]: true });
        if (on.kinds.call === SEEDS.length) {
          changed++;
          expect(on.receipts.opponent_memory_every_hand_changed).toBe(SEEDS.length);
          expect(on.receipts.opponent_memory_every_hand_bets_read).toBeGreaterThanOrEqual(
            SEEDS.length
          );
        }
      } finally {
        holdemBetReadUseStore(before);
      }
    }
    expect(changed).toBeGreaterThanOrEqual(2);
  });
});
