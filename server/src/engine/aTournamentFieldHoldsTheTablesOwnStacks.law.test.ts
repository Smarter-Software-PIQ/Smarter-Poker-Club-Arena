/**
 * LAW: THE FIELD A TOURNAMENT DECISION READS HOLDS ITS OWN TABLE AS IT IS NOW (nashfin3 for lead-28, 2026-12-28).
 * Root cause: docs/horse-root-causes.d/a-tournament-field-held-this-table-as-it-was-a-hand-ago.md
 *
 *  A  RECORDED: real contexts of Dec 26 and 27, through the real table engine. A field that still held this table as it
 *     was before its last hand is delivered with every dealt player's chips now, without the players who went out here,
 *     and with the same total to the chip. One that cannot be made to agree is delivered exactly as it was read.
 *  B  THE STAGE follows the names taken out by the loader's own rules: the corrected context equals, field for field,
 *     what deriveContext says of the same event without those players, at every size around every line.
 *  C  JOINED BY ID, all or nothing, once: another player's stack is never taken for a missing one's, a second join
 *     changes nothing, the snapshot is never written to.
 *  D  THE MARK is on the projection and in the record, and moves no strategy draw. THE RECORD holds the corrected field,
 *     so a replay prices what live priced.
 *  E  NO READER BEFORE THE JOIN: in the real engine every read of a field figure of the raw snapshot comes from the join
 *     itself, and no other engine file may start to read the raw snapshot without being named here.
 *  F  SETTLEMENT writes the table's own result (TournamentBountyPotPersistence.test.ts drives the real method).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: () => {
      throw new Error('Unexpected database read');
    },
    rpc: () => {
      throw new Error('Unexpected database RPC');
    },
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
import * as brainContext from '../services/TournamentBrainContext.js';
import {
  horseTournamentContextFromRecord,
  horseTournamentContextRecordOf,
} from './HorseTournamentContextRecord.js';
import { TOURNAMENT_CONTEXT_INCOMPLETE } from './HorseTournamentPreflop.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import {
  SETTLED_TABLE_HANDS_KEPT,
  TABLE_STACKS_ALERT_SHARE,
  TABLE_STACKS_ALERT_WINDOW,
  TABLE_STACKS_IN_FIELD,
  tableStacksRefusalWatch,
  withSettledTableHand,
  withTableStacksInField,
  type TableStacksInFieldOutcome,
} from './TournamentTableStacksInField.js';

type Ctx = brainContext.TournamentBrainContext;
interface Case {
  name: string;
  outcome: TableStacksInFieldOutcome;
  dealt: Array<[string, number, number]>;
  settled: Array<Array<[string, number, number]>>;
  ctx: Omit<Ctx, 'stacks'>;
}
const { cases } = JSON.parse(
  readFileSync(new URL('./fixtures/horse-table-stacks-in-field.json', import.meta.url), 'utf8')
) as { cases: Case[] };
const TID = 'law-event';
const NOW = Date.UTC(2026, 11, 28, 18, 0, 0);
const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);
const down = (list: readonly number[]): number[] => [...list].sort((a, b) => b - a);
const contextOf = (c: Case): Ctx =>
  ({ ...c.ctx, stacks: down(Object.values(c.ctx.stackByUser)) }) as unknown as Ctx;
const settledOf = (c: Case) =>
  c.settled.map((stacks, i) => ({
    handNumber: i + 1,
    stacks: stacks.map(([userId, dealt, end]) => ({ userId, dealt, end })),
  }));
const dealtOf = (c: Case) =>
  c.dealt.map(([user_id, , stack]) => ({ user_id, stack, totalInvested: 0 }));
const freeze = <T>(v: T): T => {
  if (v && typeof v === 'object') Object.values(v).forEach(freeze);
  return Object.freeze(v);
};

const engines: ServerTableEngine[] = [];
afterEach(() => {
  for (const engine of engines.splice(0)) {
    const e = engine as any;
    e.preciseTimer.dispose();
    e.engineTelemetry.dispose();
  }
  vi.restoreAllMocks();
});

/** The projection the real engine hands the decision for this case (a third of each stack already put in). */
function delivered(
  c: Case,
  status: 'complete' | 'incomplete' = 'complete',
  ctx: Ctx = freeze(contextOf(c))
) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  const issues = status === 'complete' ? [] : [TOURNAMENT_CONTEXT_INCOMPLETE, 'x'];
  vi.spyOn(brainContext, 'getTournamentBrainContextSnapshot').mockReturnValue({
    context: ctx,
    status,
    issues,
    ageMs: 10,
    contextProvenance: { version: 1, readAtMs: NOW, status, issues, ageMs: 10, source: null },
  } as unknown as brainContext.TournamentBrainContextSnapshot);
  const engine = new ServerTableEngine('law-table') as any;
  engines.push(engine);
  engine.tableInfo = {
    id: 'law-table',
    game_variant: 'nlh',
    game_type: 'tournament',
    tournament_id: TID,
    max_players: 9,
  };
  engine.settledTableHands = settledOf(c);
  const players = c.dealt.map(([user_id, seat, chips]) => {
    const totalInvested = Math.floor(chips / 3);
    return {
      seat,
      user_id,
      username: user_id,
      stack: chips - totalInvested,
      bet: 0,
      totalInvested,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    };
  });
  const { tournament } = engine.horseTournamentContext(
    players[0],
    players,
    players[0]!.seat,
    'nlh',
    {
      smallBlind: 10,
      bigBlind: 20,
      ante: 0,
      bigBlindAnte: false,
    }
  );
  return { t: tournament as Record<string, any>, players };
}

describe('A: real contexts through the real table engine', () => {
  it('the cases hold every kind the sample held', () => {
    expect(cases.length).toBeGreaterThanOrEqual(20);
    const of = (o: TableStacksInFieldOutcome) => cases.filter((c) => c.outcome === o).length;
    for (const o of ['already_right', 'corrected', 'player_not_in_feed', 'total_differs'] as const)
      expect(of(o)).toBeGreaterThan(0);
  });
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const before = contextOf(c);
    const { t, players } = delivered(c);
    const total = sum(before.stacks);
    if (c.outcome === 'corrected') {
      for (const p of players)
        expect(t.stackByUser[p.user_id]).toBeCloseTo(p.stack + p.totalInvested, 6);
      const here = new Set(c.dealt.map(([u]) => u));
      const out = Object.keys(before.stackByUser).filter(
        (u) => !here.has(u) && c.settled.some((h) => h.some(([s, , end]) => s === u && end === 0))
      );
      expect(t.playersLeft).toBe(before.playersLeft - out.length);
      expect(t.stacks).toHaveLength(t.playersLeft);
    } else {
      expect(t.stacks).toEqual(before.stacks);
      expect(t.playersLeft).toBe(before.playersLeft);
      for (const f of ['inMoney', 'nearBubble', 'finalTable', 'handForHandExpected'] as const)
        expect(t[f]).toBe(before[f]);
      expect(t.avgStackChips).toBe(before.avgStackChips);
      expect(t.medianStackChips).toBe(before.medianStackChips);
    }
    // never a chip more or less than the field that was read
    expect(Math.abs(sum(t.stacks) - total)).toBeLessThanOrEqual(0.005 * t.stacks.length);
    expect(t.tableStacksInField).toBe(TABLE_STACKS_IN_FIELD[c.outcome]);
  });
  it('a context that is not complete is delivered as it was read, without a mark', () => {
    const c = cases.find((x) => x.outcome === 'corrected')!;
    const { t } = delivered(c, 'incomplete');
    expect(t.stacks).toEqual(contextOf(c).stacks);
    expect(t).not.toHaveProperty('tableStacksInField');
  });
});

const PLACES = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ place: i + 1, percentage: 100 / n }));
const row = (over: Record<string, unknown>) => ({
  format_contract: 'mtt-v1',
  effective_max_players: 1000,
  tournament_type: 'MTT',
  status: 'RUNNING',
  game_type: 'NLH',
  variant: 'freezeout',
  max_players: 1000,
  table_size: 6,
  prize_pool: 1000,
  prize_pool_finalized: true,
  bounty_pool: 0,
  ...over,
});
const PLAN = (seats: number, remainder: number) => [
  ...Array.from({ length: seats }, (_, i) => ({
    position: i + 1,
    award_kind: 'seat_or_cash',
    ticket_value: 100,
    remainder_value: 0,
  })),
  ...(remainder > 0
    ? [{ position: seats + 1, award_kind: 'cash', ticket_value: 0, remainder_value: remainder }]
    : []),
];
/** The loader's own rule on an event of these stacks. */
function derived(stacks: Record<string, number>, event: { row: object; plan?: object[] }): Ctx {
  const chips = Object.values(stacks);
  return brainContext.deriveContext(
    event.row as never,
    chips.length,
    400,
    sum(chips),
    chips,
    [],
    [],
    0,
    {},
    NOW,
    {
      mysteryInventory: 'known',
      satelliteEntitlements: 'known',
      entitlementRows: (event.plan ?? []) as never,
    },
    { stackByUser: stacks }
  );
}

describe('B: the corrected context is what the loader says of the field without the players who went out', () => {
  const events: Array<[string, { row: object; plan?: object[] }]> = [
    ['a multi-table event paying 9', { row: row({ payout_structure: PLACES(9) }) }],
    ['a multi-table event paying 40', { row: row({ payout_structure: PLACES(40) }) }],
    [
      'one table paying 2',
      { row: row({ format_contract: 'sng-v1', max_players: 6, payout_structure: PLACES(2) }) },
    ],
    [
      'a satellite with 8 seats',
      { row: row({ variant: 'satellite', satellite_seats: 8 }), plan: PLAN(8, 0) },
    ],
    [
      'a satellite with 8 seats and a small place after them',
      { row: row({ variant: 'satellite', satellite_seats: 8 }), plan: PLAN(8, 2) },
    ],
    [
      'a satellite with 8 seats and a big place after them',
      { row: row({ variant: 'satellite', satellite_seats: 8 }), plan: PLAN(8, 90) },
    ],
  ];
  it.each(events)('%s', (_name, event) => {
    let corrected = 0;
    let unknown = 0;
    for (let left = 4; left <= 60; left++)
      for (const outs of [0, 1, 2]) {
        if (left - outs < 2) continue;
        const old = Object.fromEntries(
          Array.from({ length: left }, (_, i) => [`u${i}`, 1000 + 37 * i])
        );
        const now = { ...old };
        // u0 wins the chips of the players who go out, or 500 of u1's when nobody does
        const lost = outs === 0 ? 500 : 0;
        for (let i = 1; i <= outs; i++) {
          now.u0! += now[`u${i}`]!;
          delete now[`u${i}`];
        }
        now.u0! += lost;
        if (lost) now.u1! -= lost;
        const here = Object.keys(now).slice(0, Math.min(5, Object.keys(now).length));
        const read = derived(old, event);
        const { context, outcome } = withTableStacksInField(
          read,
          here.map((u) => ({ user_id: u, stack: now[u]!, totalInvested: 0 })),
          [
            {
              stacks: Object.keys(old)
                .slice(0, 5)
                .map((u) => ({ userId: u, dealt: old[u]!, end: now[u] ?? 0 })),
            },
          ]
        );
        if (outcome === 'hand_for_hand_line_unknown') {
          unknown += 1;
          expect(context).toBe(read);
          expect(read.satellite).toBe(true);
          continue;
        }
        expect(outcome).toBe('corrected');
        corrected += 1;
        const want = derived(now, event);
        // fields that follow from the clock alone are the same read; the average is a quotient
        expect(context.avgStackChips).toBeCloseTo(want.avgStackChips, 6);
        for (const f of [
          'stacks',
          'stackByUser',
          'playersLeft',
          'inMoney',
          'nearBubble',
          'finalTable',
          'handForHandExpected',
          'medianStackChips',
          'spotsPaid',
          'payoutPct',
          'satelliteSeats',
        ] as const)
          expect([left, outs, f, context[f]]).toEqual([left, outs, f, want[f]]);
      }
    expect(corrected).toBeGreaterThan(100);
    expect(unknown).toBeLessThanOrEqual(3);
  });
});

describe('C: by id, all or nothing, once', () => {
  const base = derived(
    { a: 900, b: 1100, c: 500, d: 2000, e: 1500, f: 1000, g: 1000 },
    {
      row: row({ payout_structure: PLACES(3), table_size: 2 }),
    }
  );
  const at = (chips: Record<string, number>) =>
    Object.entries(chips).map(([user_id, stack]) => ({ user_id, stack, totalInvested: 0 }));
  const hand = (...stacks: Array<[string, number, number]>) => ({
    stacks: stacks.map(([userId, dealt, end]) => ({ userId, dealt, end })),
  });
  it('a knockout: the loser leaves by name although others hold the same stack', () => {
    const j = withTableStacksInField(base, at({ a: 900, b: 2100 }), [
      hand(['a', 900, 900], ['b', 1100, 2100], ['f', 1000, 0]),
    ]);
    expect(j.outcome).toBe('corrected');
    expect(j.context.stackByUser).toEqual({ a: 900, b: 2100, c: 500, d: 2000, e: 1500, g: 1000 });
    expect(withTableStacksInField(j.context, at({ a: 900, b: 2100 }), [])).toEqual({
      context: j.context,
      outcome: 'already_right',
    });
  });
  it('a player the field does not hold is never matched to somebody else of the same stack', () => {
    const j = withTableStacksInField(base, at({ a: 900, newcomer: 1000 }), []);
    expect(j).toEqual({ context: base, outcome: 'player_not_in_feed' });
  });
  it('chips bought: the total differs, nothing moves', () => {
    const j = withTableStacksInField(base, at({ a: 1900, b: 1100 }), []);
    expect(j).toEqual({ context: base, outcome: 'total_differs' });
  });
  it('two hands behind: the figure is carried through both', () => {
    const j = withTableStacksInField(base, at({ a: 1400, b: 1100 }), [
      hand(['a', 900, 700], ['c', 500, 700]),
      hand(['a', 700, 1400], ['c', 700, 0]),
    ]);
    expect(j.outcome).toBe('corrected');
    expect(j.context.stackByUser).not.toHaveProperty('c');
  });
  it('a player who was moved away takes the stack he left with; a newer figure of his stays', () => {
    const moved = hand(['a', 900, 1000], ['c', 500, 400]);
    const j = withTableStacksInField(base, at({ a: 1000, b: 1100 }), [moved]);
    expect(j.outcome).toBe('corrected');
    expect(j.context.stackByUser.c).toBe(400);
    const newer = derived(
      { ...base.stackByUser, a: 1000, c: 450 },
      {
        row: row({ payout_structure: PLACES(3), table_size: 2 }),
      }
    );
    expect(withTableStacksInField(newer, at({ a: 1000, b: 1100 }), [moved])).toEqual({
      context: newer,
      outcome: 'already_right',
    });
  });
  it('a bust that can be bought back is not settled where a seat moves the money, and is far from it', () => {
    const knockout = [hand(['a', 900, 1400], ['c', 500, 0])];
    const near = { ...base, rebuyOpen: true, spotsPaid: 5 };
    expect(withTableStacksInField(near, at({ a: 1400, b: 1100 }), knockout).outcome).toBe(
      'bust_may_buy_back'
    );
    const far = { ...near, spotsPaid: 2 };
    expect(withTableStacksInField(far, at({ a: 1400, b: 1100 }), knockout).outcome).toBe(
      'corrected'
    );
  });
  it('a field that is not whole by name is left alone', () => {
    const j = withTableStacksInField(
      { ...base, playersLeft: base.playersLeft + 1 },
      at({ a: 800, b: 1200 }),
      []
    );
    expect(j.outcome).toBe('feed_not_by_name');
  });
  it('the last hands are kept, each once', () => {
    let hands: ReturnType<typeof withSettledTableHand> = [];
    for (const n of [1, 2, 2, 3, 4, 5, 6])
      hands = withSettledTableHand(hands, { handNumber: n, stacks: [] });
    expect(hands.map((h) => h.handNumber)).toEqual([3, 4, 5, 6].slice(-SETTLED_TABLE_HANDS_KEPT));
  });
});

describe('D: the mark', () => {
  it('is in the record under its own key', () => {
    for (const outcome of ['corrected', 'already_right', 'total_differs'] as const) {
      const c = cases.find((x) => x.outcome === outcome)!;
      const { t, players } = delivered(c);
      const record = horseTournamentContextRecordOf(
        { tournament: t, format: 'mtt', players },
        players[0]!.user_id
      ) as { k: Record<string, unknown> };
      expect(record.k.tf).toBe(TABLE_STACKS_IN_FIELD[outcome]);
      vi.restoreAllMocks();
    }
  });
  it('a window with too many fields left as read is reported, one with few is not', () => {
    const run = (share: number) => {
      const watch = tableStacksRefusalWatch();
      const seen: Array<ReturnType<typeof watch>> = [];
      for (let i = 0; i < TABLE_STACKS_ALERT_WINDOW; i++)
        seen.push(
          watch(
            i < share * TABLE_STACKS_ALERT_WINDOW
              ? i % 4 === 0
                ? 'player_not_in_feed'
                : 'total_differs'
              : i % 2
                ? 'corrected'
                : 'already_right'
          )
        );
      expect(seen.slice(0, -1).every((v) => v === null)).toBe(true);
      return seen.at(-1);
    };
    expect(run(TABLE_STACKS_ALERT_SHARE)).toBeNull();
    // the reasons are told apart: a player just seated is not the same trouble as a total that does not agree
    const over = 2 * TABLE_STACKS_ALERT_SHARE * TABLE_STACKS_ALERT_WINDOW;
    expect(run(2 * TABLE_STACKS_ALERT_SHARE)).toEqual({
      share: over / TABLE_STACKS_ALERT_WINDOW,
      decisions: TABLE_STACKS_ALERT_WINDOW,
      byReason: { player_not_in_feed: over / 4, total_differs: (3 * over) / 4 },
    });
  });
});

describe('D: the record a replay reads is the corrected field', () => {
  it.each(cases.filter((c) => c.outcome === 'corrected').map((c) => [c.name, c] as const))(
    '%s',
    (_name, c) => {
      const { t, players } = delivered(c);
      const record = horseTournamentContextRecordOf(
        { tournament: t, format: 'mtt', players },
        players[0]!.user_id
      );
      const again = horseTournamentContextFromRecord(
        JSON.parse(JSON.stringify(record)),
        players.map((p) => ({ seat: p.seat, userId: p.user_id, stack: p.stack })),
        players[0]!.seat,
        TID
      )!;
      expect(again.inexact).toEqual([]);
      const back = again.tournament as Record<string, unknown>;
      for (const f of [...FIELD_FIGURES, 'tableStacksInField'] as const)
        expect([f, back[f]]).toEqual([f, t[f]]);
      for (const p of players)
        expect((back.stackByUser as Record<string, number>)[p.user_id]).toBe(
          p.stack + p.totalInvested
        );
    }
  );
});

/** What the join may change: every one of these on the raw snapshot is this table as it was, not as it is. */
const FIELD_FIGURES = [
  'stacks',
  'stackByUser',
  'playersLeft',
  'inMoney',
  'nearBubble',
  'finalTable',
  'handForHandExpected',
  'avgStackChips',
  'medianStackChips',
] as const;

describe('E: no reader before the join', () => {
  it.each(['corrected', 'already_right', 'total_differs'] as const)(
    'on a complete snapshot (%s) only the join reads the raw field',
    (outcome) => {
      const c = cases.find((x) => x.outcome === outcome)!;
      const reads: string[] = [];
      let handedOn = false;
      const raw = new Proxy(contextOf(c), {
        get(target, key, receiver) {
          if ((FIELD_FIGURES as readonly unknown[]).includes(key)) {
            const byTheJoin = /withTableStacksInField|stageAtPlayersLeft/.test(
              new Error().stack ?? ''
            );
            // where nothing was corrected the snapshot itself goes on, after the join has said so
            if (byTheJoin) handedOn = true;
            else if (outcome === 'corrected' || !handedOn) reads.push(String(key));
          }
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
      delivered(c, 'complete', raw);
      expect(handedOn).toBe(true);
      expect(reads).toEqual([]);
    }
  );
  it('the engine files that read the raw snapshot are these, each for a use that prices nothing', () => {
    const NAMED: Record<string, [calls: number, use: string]> = {
      'ServerTableEngineTurns.ts': [1, 'the join itself'],
      'ServerTableEngineDealing.ts': [2, 'the public stage stored with each action'],
      'ServerTableEngineSettlement.ts': [1, 'the review label of a settled hand'],
      'ServerTableEngineBase.ts': [1, 'the format word of a table-speed metric'],
    };
    const here = new URL('.', import.meta.url);
    const found = readdirSync(here, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .flatMap((f) => {
        const code = readFileSync(new URL(f, here), 'utf8').replace(
          /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
          ''
        );
        const names = /\b(getTournamentBrainContext(Snapshot)?|peekTournamentBrainContext)\b/;
        const calls = code.match(new RegExp(`${names.source}\\(`, 'g'))?.length ?? 0;
        return names.test(code) ? [[f, calls]] : [];
      });
    expect(Object.fromEntries(found)).toEqual(
      Object.fromEntries(Object.entries(NAMED).map(([f, [calls]]) => [f, calls]))
    );
  });
});
