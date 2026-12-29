/**
 * LAW: THE TWO ROUTE GATES ANSWER ALIKE (PLO/NLH lane worker huopen3 for lead-28, 2026-12-28;
 * docs/horse-root-causes.d/the-push-fold-line-asked-the-horses-own-stack-not-the-stack-in-play.md).
 *
 * Which preflop source routes the public state allows is written twice, on purpose. HorsePhase6Attribution
 * (necessaryReferenceRouteGates) decides whether the live engine accepts a decision's receipt; a refused receipt folds
 * the seat. horseDecision/replay/independentQualification.ts restates the rule and may import nothing from production
 * policy, so that a fault in production cannot agree with itself. Two copies with nothing between them drift: the live
 * one was amended for the solved answer to a first all-in (2026-11-09) and for the frequent raiser's price (2026-10-22)
 * and the replay copy was not, so it disagreed with decisions the live table accepts.
 *
 * What holds:
 *   1. on every state of the grid both gates give the answer written beside it: a corner is a pair of states on the two
 *      sides of one condition, so neither copy can lose or move a condition unseen;
 *   2. every condition either file reads is listed in theTwoRouteGatesAnswerAlike.census.json with the corner that
 *      crosses it (or the reason it has none). A new condition in either file is red until it has its corner.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { necessaryReferenceRouteGates } from './HorsePhase6Attribution.js';
import { qualifyHorseDecisionIndependently } from './horseDecision/replay/independentQualification.js';

type Route = 'chart_open_jam' | 'chart_bb_defend' | 'variant_price';
type Act = [seat: number, action: string, amount: number, full?: boolean];
interface State {
  /** big blinds behind and in, per seat, in seat order; the big blind is 100 chips */
  seats: Array<{ behind: number; bet?: number; allIn?: boolean; folded?: boolean; out?: boolean }>;
  dealer: number;
  hero: number;
  acts?: Act[];
  bet?: number;
  cash?: boolean;
  cards?: number;
  dead?: number;
  gs?: Record<string, unknown>;
  tour?: Record<string, unknown>;
  opts?: Record<string, unknown>;
}
const BB = 100;
const deck = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7'].map((rank) => ({ rank, suit: 'spades' }));

function snapshot(s: State) {
  const players = s.seats.map((p, i) => ({
    seat: i + 1,
    user_id: `00000000-0000-4000-8000-00000000000${i + 1}`,
    username: 'seat',
    stack: Math.round(p.behind * BB * 100) / 100,
    bet: Math.round((p.bet ?? 0) * BB * 100) / 100,
    totalInvested: Math.round((p.bet ?? 0) * BB * 100) / 100,
    cards: i + 1 === s.hero ? deck.slice(0, s.cards ?? 2) : [],
    knownDeadCards: i + 1 === s.hero ? deck.slice(0, s.dead ?? 0) : [],
    is_folded: p.folded === true,
    is_all_in: p.allIn === true,
    is_sitting_out: p.out === true,
    is_horse: true,
  }));
  const actionHistory = (s.acts ?? []).map(([seat, action, amount, full], i) => ({
    seat,
    userId: players[seat - 1].user_id,
    action,
    amount: amount * BB,
    stage: 'preflop',
    timestamp: i,
    ...(full ? { isFullRaise: true } : {}),
  }));
  const gameState = {
    stage: 'preflop',
    gameMode: s.cash ? 'cash' : 'tournament',
    gameVariant: 'nlh',
    bigBlind: BB,
    smallBlind: BB / 2,
    currentBet: (s.bet ?? Math.max(1, ...s.seats.map((p) => p.bet ?? 0))) * BB,
    pot: players.reduce((a, p) => a + p.bet, 0),
    dealerSeat: s.dealer,
    dealtSeatIds: players.map((p) => p.seat),
    players,
    actionHistory,
    communityCards: [],
    ...(s.cash
      ? {}
      : {
          tournament: { schemaVersion: 1, contextStatus: 'complete', satellite: false, ...s.tour },
        }),
    ...s.gs,
  };
  return { player: players[s.hero - 1], gameState, opts: s.opts ?? {} };
}
const live = (route: Route, s: State): boolean =>
  necessaryReferenceRouteGates(route, snapshot(s) as never);
const replay = (route: Route, s: State): boolean =>
  qualifyHorseDecisionIndependently({
    ...snapshot(s),
    attribution: undefined,
  } as never).admissibleRoutes.includes(route);

// ---- the states
const PLO4 = { gameVariant: 'plo4' };
/** Three dealt, the Horse on the button first in (seat 1), blinds in seats 2 and 3. */
const button = (behind: number, over: Partial<State> = {}): State => ({
  seats: [{ behind }, { behind: 40, bet: 0.5 }, { behind: 40, bet: 1 }],
  dealer: 1,
  hero: 1,
  ...over,
});
/** Two dealt, the Horse on the button first in with `own` and the other with `his` (whole stacks). */
const headsUp = (own: number, his: number, over: Partial<State> = {}): State => ({
  seats: [
    { behind: own - 0.5, bet: 0.5 },
    { behind: his - 1, bet: 1 },
  ],
  dealer: 1,
  hero: 1,
  ...over,
});
/** Two dealt, the button all in for `jam`; the Horse in the big blind with `own` (whole stacks). */
const smallBlindJam = (jam: number, own: number, over: Partial<State> = {}): State => ({
  seats: [
    { behind: 0, bet: jam, allIn: true },
    { behind: own - 1, bet: 1 },
  ],
  dealer: 1,
  hero: 2,
  acts: [[1, 'all_in', jam, true]],
  ...over,
});
/** Four dealt, seat 4 all in first for `jam`; the Horse on the button (seat 1). */
const earlyJam = (jam: number, own: number, over: Partial<State> = {}): State => ({
  seats: [
    { behind: own },
    { behind: 40, bet: 0.5 },
    { behind: 40, bet: 1 },
    { behind: 0, bet: jam, allIn: true },
  ],
  dealer: 1,
  hero: 1,
  acts: [[4, 'all_in', jam, true]],
  ...over,
});
/** Three dealt, seat 3... the button raises to `to`; the Horse in the big blind with `behind` left. */
const raised = (to: number, behind: number, over: Partial<State> = {}): State => ({
  seats: [
    { behind: 60, bet: to },
    { behind: 40, bet: 0.5, folded: true },
    { behind, bet: 1 },
  ],
  dealer: 1,
  hero: 3,
  acts: [
    [1, 'raise', to, true],
    [2, 'fold', 0],
  ],
  ...over,
});
/** Two dealt, four-card Omaha: the button opened to `to` out of `inPlay`; the Horse in the big blind with 60. */
const omahaBigBlind = (to: number, inPlay: number, over: Partial<State> = {}): State => ({
  seats: [
    { behind: inPlay - to, bet: to },
    { behind: 59, bet: 1 },
  ],
  dealer: 1,
  hero: 2,
  cards: 4,
  gs: PLO4,
  acts: [[1, 'raise', to, true]],
  ...over,
});
/** `n` opponents all in for the same bet, six-card Omaha: the deck must hold their cards. */
const crowd = (n: number, over: Partial<State> = {}): State => ({
  seats: [
    { behind: 20 },
    ...Array.from({ length: n }, () => ({ behind: 0, bet: 20, allIn: true })),
  ],
  dealer: 1,
  hero: 1,
  cards: 6,
  acts: Array.from({ length: n }, (_, i) => [i + 2, 'all_in', 20, i === 0] as Act),
  gs: { gameVariant: 'plo6' },
  ...over,
});
const NO_TABLE = { opts: { nashCallVsJam: false } };

/** name, route, [state, admitted] ... : each corner crosses one condition. */
const CORNERS: Array<[string, Route, ...Array<[State, boolean]>]> = [
  [
    'open chart: 15 big blinds of its own',
    'chart_open_jam',
    [button(15), true],
    [button(15.01), false],
  ],
  ['open chart: chips', 'chart_open_jam', [button(1), true], [button(0), false]],
  [
    'open chart: the stack in play, two dealt in',
    'chart_open_jam',
    [headsUp(30, 15), true],
    [headsUp(30, 15.01), false],
    [headsUp(10, 30), true],
  ],
  [
    'open chart: the stack in play only with two dealt in to a trusted tournament hand',
    'chart_open_jam',
    [headsUp(30, 10, { tour: { satellite: true } }), false],
    [headsUp(30, 10, { tour: { contextStatus: 'incomplete' } }), false],
    [headsUp(30, 10, { gs: { allInOrFold: true } }), false],
    [headsUp(30, 10, { cash: true }), false],
    // the only opponent is away from the table
    [
      headsUp(30, 10, {
        seats: [
          { behind: 29.5, bet: 0.5 },
          { behind: 9, bet: 1, out: true },
        ],
      }),
      false,
    ],
    [headsUp(30, 10, { gs: { tournament: undefined } }), false],
    [
      button(30, { seats: [{ behind: 30 }, { behind: 9, bet: 0.5 }, { behind: 9, bet: 1 }] }),
      false,
    ],
    [headsUp(10, 30, { tour: { satellite: true } }), true],
  ],
  [
    'open chart: nobody in',
    'chart_open_jam',
    [button(10), true],
    [button(10, { acts: [[2, 'raise', 2, true]], bet: 2 }), false],
    [button(10, { acts: [[2, 'call', 1]] }), false],
    [button(10, { acts: [[2, 'all_in', 0.6]] }), false],
  ],
  [
    'open chart: a bet with no recorded raise is a raise',
    'chart_open_jam',
    [button(10, { bet: 1 }), true],
    [button(10, { bet: 1.06 }), false],
    [button(10, { bet: 5 }), false],
  ],
  [
    'open chart: a price of one big blind',
    'chart_open_jam',
    [button(10, { bet: 1 }), true],
    [button(10, { bet: 1.04 }), false],
  ],
  [
    'open chart: never the big blind',
    'chart_open_jam',
    [button(10), true],
    [
      {
        seats: [
          { behind: 40, folded: true },
          { behind: 40, bet: 0.5, folded: true },
          { behind: 9, bet: 1 },
        ],
        dealer: 1,
        hero: 3,
        acts: [
          [1, 'fold', 0],
          [2, 'fold', 0],
        ],
      },
      false,
    ],
  ],
  [
    'charts: two-card no-limit, no straddle, the charts on',
    'chart_open_jam',
    [button(10), true],
    [button(10, { gs: PLO4, cards: 4 }), false],
    [button(10, { cards: 3 }), false],
    [button(10, { gs: { gameVariant: 'short_deck' } }), false],
    [button(10, { gs: { gameVariant: 'flh' } }), false],
    [button(10, { gs: { straddleActive: true } }), false],
    [button(10, { opts: { v27GtoCharts: false } }), false],
  ],
  [
    'small blind all-in: 25 big blinds matched',
    'chart_bb_defend',
    [smallBlindJam(25, 40, NO_TABLE), true],
    [smallBlindJam(25.01, 40, NO_TABLE), false],
    [smallBlindJam(40, 25, NO_TABLE), true],
  ],
  [
    'small blind all-in: the big blind, against the small blind, alone',
    'chart_bb_defend',
    [smallBlindJam(10, 40, NO_TABLE), true],
    [earlyJam(10, 40, NO_TABLE), false],
    [
      {
        ...earlyJam(10, 40, NO_TABLE),
        hero: 3,
      },
      false,
    ],
  ],
  [
    'small blind all-in: one opponent, a player away counts only without the seat rule',
    'chart_bb_defend',
    ...(
      [
        [{}, true],
        [{ v13: false }, false],
      ] as Array<[Record<string, unknown>, boolean]>
    ).map(([o, admitted]): [State, boolean] => [
      {
        seats: [
          { behind: 40, out: true },
          { behind: 0, bet: 10, allIn: true },
          { behind: 39, bet: 1 },
        ],
        dealer: 1,
        hero: 3,
        acts: [[2, 'all_in', 10, true]],
        opts: { nashCallVsJam: false, ...o },
      },
      admitted,
    ]),
  ],
  [
    'small blind all-in: his action is the all-in, and there is a price',
    'chart_bb_defend',
    [smallBlindJam(10, 40, NO_TABLE), true],
    [smallBlindJam(10, 40, { ...NO_TABLE, acts: [[1, 'raise', 10, true]] }), false],
    [smallBlindJam(10, 40, { ...NO_TABLE, bet: 1 }), false],
  ],
  [
    'first all-in: 20 big blinds matched',
    'chart_bb_defend',
    [earlyJam(20, 40), true],
    [earlyJam(20.01, 40), false],
    [earlyJam(40, 20), true],
    [earlyJam(40, 20.01), false],
  ],
  [
    'first all-in: only the all-in, nobody else in, the Horse has not acted',
    'chart_bb_defend',
    [earlyJam(10, 40), true],
    [earlyJam(10, 40, { acts: [[4, 'raise', 10, true]] }), false],
    [
      earlyJam(10, 40, {
        acts: [
          [4, 'all_in', 10, true],
          [2, 'call', 10],
        ],
      }),
      false,
    ],
    [
      earlyJam(10, 40, {
        acts: [
          [2, 'call', 1],
          [4, 'all_in', 10, true],
        ],
      }),
      false,
    ],
    [
      earlyJam(10, 40, {
        acts: [
          [1, 'call', 1],
          [4, 'all_in', 10, true],
        ],
      }),
      false,
    ],
    [
      earlyJam(10, 40, {
        acts: [
          [2, 'raise', 3, true],
          [4, 'all_in', 10, true],
        ],
      }),
      false,
    ],
  ],
  [
    'first all-in: the raiser is all in, not at an All-In-Or-Fold table, its switch',
    'chart_bb_defend',
    [earlyJam(10, 40), true],
    [
      earlyJam(10, 40, {
        seats: [
          { behind: 40 },
          { behind: 40, bet: 0.5 },
          { behind: 40, bet: 1 },
          { behind: 5, bet: 10 },
        ],
      }),
      false,
    ],
    [earlyJam(10, 40, { gs: { allInOrFold: true } }), false],
    [earlyJam(10, 40, NO_TABLE), false],
  ],
  [
    'price: a quarter of the stack, one raise',
    'variant_price',
    [raised(3.5, 10), true],
    [raised(3.49, 10), false],
    [raised(3.5, 10, { gs: PLO4, cards: 4 }), true],
    [raised(3.49, 10, { gs: PLO4, cards: 4 }), false],
  ],
  [
    'price: heads-up Omaha high, 40% of what is left of the stack in play',
    'variant_price',
    // in play 6: the big blind has 5 of it left, the call is 2; its own stack is 60
    [omahaBigBlind(3, 6), true],
    [omahaBigBlind(3, 6.02), false],
    [omahaBigBlind(3, 6, { cards: 5, gs: { gameVariant: 'plo5' } }), true],
    [omahaBigBlind(3, 6, { cards: 6, gs: { gameVariant: 'plo6' } }), true],
  ],
  [
    'price: the stack in play only for Omaha high, two dealt in, a trusted tournament hand, no bomb pot',
    'variant_price',
    [omahaBigBlind(3, 6), true],
    [omahaBigBlind(3, 6, { gs: { gameVariant: 'plo8' } }), false],
    [omahaBigBlind(3, 6, { gs: { gameVariant: 'nlh' }, cards: 2 }), false],
    [omahaBigBlind(3, 6, { gs: { gameVariant: 'plo4', bombPot: true } }), false],
    [omahaBigBlind(3, 6, { tour: { satellite: true } }), false],
    [omahaBigBlind(3, 6, { cash: true }), false],
  ],
  [
    'price: a second raise, or an all-in raiser, at any price',
    'variant_price',
    [raised(2, 60), false],
    [
      raised(2, 60, {
        acts: [
          [3, 'raise', 1, true],
          [1, 'raise', 2, true],
        ],
      }),
      true,
    ],
    [
      raised(2, 60, {
        seats: [
          { behind: 0, bet: 2, allIn: true },
          { behind: 40, bet: 0.5, folded: true },
          { behind: 60, bet: 1 },
        ],
      }),
      true,
    ],
  ],
  [
    'price: a raiser, a price, its switch, not at an All-In-Or-Fold table',
    'variant_price',
    [raised(5, 10), true],
    [raised(5, 10, { acts: [], bet: 5 }), false],
    [raised(5, 10, { bet: 1 }), false],
    [raised(5, 10, { opts: { v38Ev: false } }), false],
    [raised(5, 10, { gs: { allInOrFold: true } }), false],
  ],
  [
    'price: the deck holds the cards of everyone in for the bet',
    'variant_price',
    [crowd(6), true],
    [crowd(7), false],
    [crowd(6, { dead: 5 }), true],
    [crowd(6, { dead: 6 }), false],
  ],
  [
    'price: someone is in for the bet',
    'variant_price',
    [raised(5, 10), true],
    [
      raised(5, 10, {
        seats: [
          { behind: 60, bet: 5, folded: true },
          { behind: 40, bet: 0.5, folded: true },
          { behind: 10, bet: 1 },
        ],
      }),
      false,
    ],
    [
      raised(5, 10, {
        seats: [
          { behind: 60, bet: 5, out: true },
          { behind: 40, bet: 0.5, folded: true },
          { behind: 10, bet: 1 },
        ],
      }),
      false,
    ],
    [
      raised(5, 10, {
        seats: [
          { behind: 60, bet: 4.99 },
          { behind: 40, bet: 0.5, folded: true },
          { behind: 10, bet: 1 },
        ],
        bet: 5,
      }),
      false,
    ],
  ],
];

// ---- the conditions either file reads
const HERE = new URL('./', import.meta.url);
function region(file: string, from: string, to: string): string {
  const source = readFileSync(new URL(file, HERE), 'utf8');
  const a = source.indexOf(from);
  const b = source.indexOf(to, a);
  expect(a, `${file}: ${from}`).toBeGreaterThan(0);
  expect(b, `${file}: ${to}`).toBeGreaterThan(a);
  return source.slice(a, b);
}
/** Every comparison of the text, as written, once. */
function conditions(text: string): string[] {
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\s+/g, ' ');
  const out = new Set<string>();
  for (const part of code.split(/&&|\|\||;|=>|\?(?![.?])|[{}]/)) {
    const t = part.trim();
    if (/===|!==|<=|>=| < | > |\.some\(|\.includes\(/.test(t)) out.add(t);
  }
  return [...out].sort();
}
const CENSUS = JSON.parse(
  readFileSync(new URL('./theTwoRouteGatesAnswerAlike.census.json', import.meta.url), 'utf8')
) as {
  live: Record<string, string>;
  replay: Record<string, string>;
  stackInPlay: Record<string, string>;
};

describe('LAW: the two route gates answer alike', () => {
  for (const [name, route, ...states] of CORNERS)
    it(`corner: ${name}`, () => {
      expect(new Set(states.map(([, admitted]) => admitted)).size, 'a corner has two sides').toBe(
        2
      );
      states.forEach(([s, admitted], i) => {
        expect({ i, live: live(route, s) }).toEqual({ i, live: admitted });
        expect({ i, replay: replay(route, s) }).toEqual({ i, replay: admitted });
      });
    });

  it('on every state of the grid the two gates agree about every route', () => {
    const differ: string[] = [];
    for (const [name, , ...states] of CORNERS)
      states.forEach(([s], i) => {
        for (const route of ['chart_open_jam', 'chart_bb_defend', 'variant_price'] as const)
          if (live(route, s) !== replay(route, s))
            differ.push(`${name} #${i} ${route}: live ${live(route, s)}`);
      });
    expect(differ).toEqual([]);
  });

  it('every condition either gate reads has its corner, or says why it has none', () => {
    const names = new Set(CORNERS.map(([name]) => name));
    const read = {
      live: conditions(
        region(
          './HorsePhase6Attribution.ts',
          'export function necessaryReferenceRouteGates(',
          '/**\n * THE OPTION A ROUTE WAS ADMITTED THROUGH'
        )
      ),
      replay: conditions(
        region(
          './horseDecision/replay/independentQualification.ts',
          '// (5) Route admissibility',
          "admissible.push('intent_engine')"
        ) +
          region(
            './horseDecision/replay/independentQualification.ts',
            'function openAllInAnsweredByTheCallTable(',
            '// The five checks'
          )
      ),
      stackInPlay: conditions(
        region(
          './HorseHeadsUpStackInPlay.ts',
          'export function headsUpTournamentStackInPlay(',
          '\n}\n'
        )
      ),
    };
    const problems: string[] = [];
    for (const side of ['live', 'replay', 'stackInPlay'] as const) {
      for (const c of read[side])
        if (!(c in CENSUS[side])) problems.push(`${side}: a condition with no corner: ${c}`);
      for (const [c, corner] of Object.entries(CENSUS[side])) {
        if (!read[side].includes(c)) problems.push(`${side}: a listed condition is gone: ${c}`);
        if (!names.has(corner) && !/^none: .{15,}/.test(corner))
          problems.push(`${side}: ${c} names no corner of this law: ${corner}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
