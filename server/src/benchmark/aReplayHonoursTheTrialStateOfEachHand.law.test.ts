/**
 * LAW: A REPLAY DECIDES A HAND AN OPTION TRIAL FLIPPED WITH THE STATE THAT HAND RAN UNDER, OR REFUSES IT BY NAME
 * (2026-12-26, PLO lead-27 worker trialsafe31; record:
 * docs/horse-root-causes.d/a-replay-did-not-know-which-hands-a-trial-had-flipped.md).
 *
 * WHY. A randomised option trial (engine/HorseOptionTrial.ts) runs its one option flipped in the hands it treats. No
 * switch row says so and the stored decision record names no option state, so the replay, which decided every hand
 * with the one --switch set, replayed a treated hand under a state it never ran with. Found before the first trial
 * was started: every start condition of the omahaCardImpact harm trial was true while one-shot grade windows were
 * open on the same hands.
 *
 * WHAT. Every input here comes from the real producer:
 *  - the trial is the engine's own parse of a delivered configuration (parseOptionTrialConfig);
 *  - whether the hand is treated is the engine's own answer for the decision (optionTrialDecisionOf on the state the
 *    replay itself builds for the node and the fence the table engine writes);
 *  - the decision the treated hand ran is the brain's decision under the engine's own treated states
 *    (optionTrialTreatedStates), on the same node and seeds;
 *  - the receipt is the engine's own (optionTrialReceiptOf), and the exposed-hands list is built by the shipped
 *    builder (scripts/ops/horse-trial-exposed-hands-lib.mjs) from rows of the shape its own SELECT returns.
 * On a committed PLO5 cash hand whose river bet omahaCardImpact changes on every seed: replayed with the live row the
 * treated hand's decision is NOT the one it ran (the fault); with the list it IS (honour), or the hand is refused
 * (exclude). The offline arm rule equals the engine's on every key. Fails on the code before this law: the replay
 * ignored the list (the honoured replay still differed) and wrote no trial mark.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../engine/HorseComplaintReplay.js';
import {
  OPTION_TRIAL_HASH_PREFIX,
  OPTION_TRIAL_STALE_MS,
  optionTrialDecisionOf,
  optionTrialHandKeyOf,
  optionTrialReceiptOf,
  optionTrialTreatedOf,
  optionTrialTreatedStates,
  parseOptionTrialConfig,
  type OptionTrial,
} from '../engine/HorseOptionTrial.js';
import { optionSwitchStatesFrom } from '../engine/HorseOptionSwitch.js';
import { AsOfBetRead, replayJob, type ReplayLine } from './MemoryOnRealNodeReplay.js';
import {
  REPLAY_TRIAL_HONOURED,
  REPLAY_TRIAL_STATES,
  ReplayTrialHands,
} from './ReplayTrialState.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../../..');
const LIB = join(REPO, 'scripts/ops/horse-trial-exposed-hands-lib.mjs');
// the shipped builder, loaded as the job loads it (a plain ES module outside the server's sources)
const lib = (await import(/* @vite-ignore */ pathToFileURL(LIB).href)) as {
  TRIAL_HASH_PREFIX: string;
  TRIAL_STALE_MS: number;
  EXPOSED_STATES: readonly string[];
  HONOURED_STATES: readonly string[];
  trialHandKey: (t: unknown, n: unknown) => string | null;
  trialTreated: (id: string, key: string, share: number) => boolean;
  exposedHands: (
    trials: unknown[],
    hands: unknown[],
    trips: unknown[],
    builtAtMs: number,
    scope: string
  ) => {
    exposed: { hands: Record<string, { t: string; s: string; o?: number }> };
    contradictions: unknown[];
    unkeyed: unknown[];
    counts: { exposed: number; inScope: number; hands: number; duplicates: number };
  };
  readExposed: (v: unknown) => { hands: Record<string, unknown> };
  filterRecords: (r: unknown[], e: unknown, key?: string) => { kept: unknown[]; dropped: number };
  exposedSql: (a: string, b: string) => { trials: string; trips: string; hands: string };
};

const TRIAL_ID = '7d1f3a52-6c1e-4b7a-9e55-2f0a8c4d9b11';
const TABLE = '00000000-0000-4000-8000-000000000007';
const STARTS = '2026-12-27T12:00:00.000Z';
const EXPIRES = '2027-02-07T12:00:00.000Z';
const NOW = Date.parse('2026-12-28T00:00:00.000Z');
const T = Date.parse('2026-12-27T18:00:00.000Z');
const OPTION = 'omahaCardImpact';
const LIVE_ROWS = [{ option: OPTION, state: 'on' }];

/** The delivered configuration of the first trial's shape (turn_off, PLO4 and PLO5, turn and river, half the hands). */
const config = {
  version: 2,
  trials: [
    {
      trial_id: TRIAL_ID,
      option: OPTION,
      game: 'plo45',
      direction: 'turn_off',
      streets: ['turn', 'river'],
      share_bp: 5000,
      extended: true,
      starts_at: STARTS,
      expires_at: EXPIRES,
      declared_changes: ['check>bet', 'bet>check', 'bet>bet'],
    },
  ],
};
/** The trial row as public.ca_horse_option_trial holds it (the builder's `trials` SELECT). */
const trialRow = {
  trial_id: TRIAL_ID,
  option: OPTION,
  direction: 'turn_off',
  game: 'plo45',
  streets: ['turn', 'river'],
  share_bp: 5000,
  starts_at: STARTS,
  stopped_at: null,
  expires_at: EXPIRES,
  status: 'running',
};

const fx = JSON.parse(
  readFileSync(
    join(HERE, '../engine/horseComplaints/plo5-paired-board-river-barrel-no-boat.fixture.json'),
    'utf8'
  )
) as {
  variant: string;
  players: Array<{ seat: number; isHorse: boolean }>;
  hole: Record<string, ExtractedHand['horseHoleCards'][string]>;
  actions: ComplaintAction[];
};
const SEAT = 3;
const ORD = 17; // the Horse's river bet with nothing to call, heads-up
const uid = (seat: number) => `u${seat}`;
const handId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function handOf(handNumber: number): ExtractedHand {
  return {
    handId: handId(handNumber),
    tableId: TABLE,
    handNumber,
    variant: fx.variant,
    bigBlind: 2,
    smallBlind: 1,
    publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' } as never,
    players: fx.players.map((p) => ({ seat: p.seat, userId: uid(p.seat), isHorse: p.isHorse })),
    horseHoleCards: { [uid(SEAT)]: fx.hole[String(SEAT)]! },
    actions: fx.actions.map(
      (a) => ({ ...a, userId: uid(a.seat), timestamp: T + a.ord }) as ComplaintAction
    ),
  };
}

/** The engine's own answer for the node: the trial decision of the request the table engine would send. */
function engineDecision(trial: OptionTrial, hand: ExtractedHand) {
  const node = hand.actions.find((a) => a.ord === ORD)!;
  const st = stateAt(hand, node);
  return optionTrialDecisionOf(trial, optionSwitchStatesFrom({ [OPTION]: 'on' }), {
    // the table engine's fence: <table>:<hand number>:<seat>:<lease>:<turn> (ServerTableEngineTurns)
    fence: [hand.tableId, hand.handNumber, SEAT, 3, 'turn-1'].join(':'),
    // the deciding player as the replay hands him to the brain (his own cards with him)
    player: st.hero,
    gameState: st.gs,
  } as never);
}

const SEEDS = [1, 7, 42];
function replay(
  hand: ExtractedHand,
  rows: ReadonlyArray<{ option: string; state: string }>,
  trial?: ReplayTrialHands | null,
  armSpecs?: Record<string, string[]>
) {
  const lines: ReplayLine[] = [];
  const { meta } = replayJob(
    { hands: [{ hand, nodes: [{ seat: SEAT, street: 'river', ord: ORD }] }] },
    rows,
    {
      seeds: SEEDS,
      ...(armSpecs ? { armSpecs } : {}),
      memory: { history: null, betRead: new AsOfBetRead([]), allowMemoryOff: true } as never,
      ...(trial !== undefined ? { trial } : {}),
      onLine: (l) => lines.push(l),
    }
  );
  return { line: lines[0]!, meta };
}
const seedsOf = (line: ReplayLine, arm = 'off') => JSON.stringify(line.arms?.[arm]?.seeds);

/** The hand's row as the builder's `hands` SELECT returns it. */
const handRow = (hand: ExtractedHand, receipts: unknown[], over: Record<string, unknown> = {}) => ({
  id: hand.handId,
  t: hand.tableId,
  n: hand.handNumber,
  s: new Date(T).toISOString(),
  e: new Date(T + 60_000).toISOString(),
  g: hand.variant,
  sp: 'table',
  aof: false,
  as: 'chips',
  st: ['preflop', 'flop', 'turn', 'river'],
  r: receipts,
  ...over,
});

describe('LAW: a replay honours the trial state of each hand', () => {
  const trial = parseOptionTrialConfig(config, NOW).trial!;
  // the first hand numbers the ENGINE treats and does not treat (never typed by hand)
  let treatedNo = 0;
  let untreatedNo = 0;
  for (let n = 1; n < 200 && (!treatedNo || !untreatedNo); n++) {
    const d = engineDecision(trial, handOf(n));
    if (d?.treated && !treatedNo) treatedNo = n;
    if (d && !d.treated && !untreatedNo) untreatedNo = n;
  }
  const treated = handOf(treatedNo);
  const untreated = handOf(untreatedNo);
  const treatedRows = Object.entries(
    optionTrialTreatedStates(optionSwitchStatesFrom({ [OPTION]: 'on' })!, trial)
  ).map(([option, state]) => ({ option, state: String(state) }));
  // what each hand RAN: the treated one under the engine's treated states, the other under the live row
  const ranTreated = replay(treated, treatedRows).line;
  const ranLive = replay(treated, LIVE_ROWS).line;
  const receiptOf = (applied: boolean, ordinal = ORD - 1) => {
    const d = engineDecision(trial, treated)!;
    const r = optionTrialReceiptOf(
      d,
      { action: 'bet', amount: 244 },
      { action: 'check', amount: 0 },
      applied
    );
    // the receipt row as the builder's SELECT returns it: `o` = the action ordinal the engine keeps (the node's ord - 1)
    return { t: r.trialId, arm: r.arm, ap: r.applied, o: ordinal };
  };
  const listOf = (hands: unknown[], scope = 'reach') =>
    lib.exposedHands([trialRow], hands, [], NOW, scope);

  it('the trial is in force, the engine treats one hand and not the other, and the option changes this decision', () => {
    expect(trial).not.toBeNull();
    expect(treatedNo).toBeGreaterThan(0);
    expect(untreatedNo).toBeGreaterThan(0);
    expect(engineDecision(trial, treated)).toMatchObject({ treated: true, arm: 'off' });
    expect(engineDecision(trial, untreated)).toMatchObject({ treated: false, arm: 'on' });
    expect(ranTreated.error).toBeUndefined();
    expect(ranLive.error).toBeUndefined();
    // not vacuous: on every seed the decision with the option off is another decision
    const a = ranLive.arms!.off!.seeds;
    const b = ranTreated.arms!.off!.seeds;
    expect(a).toHaveLength(SEEDS.length);
    for (let i = 0; i < SEEDS.length; i++)
      expect(JSON.stringify(a[i])).not.toBe(JSON.stringify(b[i]));
  });

  it('THE FAULT: replayed with the live row and no list, a treated hand is not decided as it ran', () => {
    const { line, meta } = replay(treated, LIVE_ROWS);
    expect(seedsOf(line)).not.toBe(seedsOf(ranTreated));
    expect(line.trial).toBeUndefined();
    expect(meta.trial).toBeUndefined();
  });

  it("HONOUR: the list knows the receipt's own decision; that one is decided with the state it ran under", () => {
    const built = listOf([handRow(treated, [receiptOf(true)]), handRow(untreated, [])]);
    expect(built.contradictions).toEqual([]);
    expect(built.exposed.hands).toEqual({
      [treated.handId]: { t: TRIAL_ID, s: 'applied', o: ORD - 1 },
    });
    const hands = ReplayTrialHands.from(JSON.parse(JSON.stringify(built.exposed)), 'honour');
    const { line, meta } = replay(treated, LIVE_ROWS, hands);
    expect(line.error).toBeUndefined();
    expect(seedsOf(line)).toBe(seedsOf(ranTreated));
    expect(line.trial).toEqual({ id: TRIAL_ID, option: OPTION, state: 'applied', ran: 'off' });
    expect(meta.trial).toMatchObject({ mode: 'honour', listed: 1, handsSeen: 1, nodesFlipped: 1 });
  });

  it('HONOUR REFUSES WHAT THE LIST CANNOT KNOW: a later decision, and a hand with no receipt', () => {
    const honour = (row: unknown) =>
      replay(treated, LIVE_ROWS, ReplayTrialHands.from(listOf([row]).exposed, 'honour')).line;
    // the hand's first changed decision came EARLIER: this later one may have been screened, nothing per hand says
    const later = honour(handRow(treated, [receiptOf(true, ORD - 4)]));
    expect(later.refused).toBe('trial_state_not_recorded');
    expect(later.arms).toBeUndefined();
    // the hand's first changed decision comes LATER: this one is the same under both states, decided as switched
    const before = honour(handRow(treated, [receiptOf(true, ORD + 2)]));
    expect(before.refused).toBeUndefined();
    expect(seedsOf(before)).toBe(seedsOf(ranLive));
    expect(before.trial).toEqual({ id: TRIAL_ID, option: OPTION, state: 'applied' });
    // the receipt's own decision when the flip was NOT acted on (screened): decided as switched
    const screened = honour(handRow(treated, [receiptOf(false)]));
    expect(seedsOf(screened)).toBe(seedsOf(ranLive));
    expect(screened.trial).toMatchObject({ state: 'not_applied' });
    // no receipt: the worker may have run the hand untreated (a trip, a stale delivery): refused, never flipped
    const none = honour(handRow(treated, []));
    expect(listOf([handRow(treated, [])]).exposed.hands[treated.handId]).toEqual({
      t: TRIAL_ID,
      s: 'no_receipt',
    });
    expect(none.refused).toBe('trial_state_not_recorded');
    // a node on a street the trial does not act on is decided as every other node
    const flopMark = ReplayTrialHands.from(listOf([handRow(treated, [])]).exposed, 'honour').at(
      treated.handId,
      'flop',
      9
    );
    expect(flopMark).toMatchObject({ do: 'keep' });
  });

  it('an untreated hand is not listed and replays exactly as without a list', () => {
    const built = listOf([handRow(treated, [receiptOf(true)]), handRow(untreated, [])]);
    const hands = ReplayTrialHands.from(built.exposed, 'honour');
    const { line } = replay(untreated, LIVE_ROWS, hands);
    expect(line.trial).toBeUndefined();
    expect(seedsOf(line)).toBe(seedsOf(replay(untreated, LIVE_ROWS).line));
    expect(seedsOf(line)).toBe(seedsOf(ranLive));
  });

  it('every arm is flipped; an arm that names the trial option itself keeps what it names', () => {
    const hands = ReplayTrialHands.from(
      listOf([handRow(treated, [receiptOf(true)])]).exposed,
      'honour'
    );
    const { line } = replay(treated, LIVE_ROWS, hands, {
      other: ['omahaStreetPlan'],
      named: [OPTION],
    });
    const plain = replay(treated, treatedRows, undefined, { other: ['omahaStreetPlan'] }).line;
    expect(seedsOf(line, 'off')).toBe(seedsOf(ranTreated));
    expect(seedsOf(line, 'other')).toBe(seedsOf(plain, 'other'));
    expect(seedsOf(line, 'named')).toBe(seedsOf(ranLive));
  });

  it('EXCLUDE: every node of an exposed hand is refused by name and decided on no arm', () => {
    const hands = ReplayTrialHands.from(
      listOf([handRow(treated, [receiptOf(true)])]).exposed,
      'exclude'
    );
    const { line, meta } = replay(treated, LIVE_ROWS, hands);
    expect(line.refused).toBe('trial_treated_hand');
    expect(line.arms).toBeUndefined();
    expect(line.trial).toEqual({ id: TRIAL_ID, option: OPTION, state: 'applied' });
    expect(meta.trial).toMatchObject({ mode: 'exclude', nodesRefused: 1, nodesFlipped: 0 });
  });

  it('a hand whose state was not recorded is refused in honour mode, each by its state', () => {
    const cases: Array<[string, unknown, unknown[]]> = [
      // inside the first 300 s after the start a worker may not hold the trial yet
      [
        'boundary',
        handRow(treated, [], {
          s: new Date(Date.parse(STARTS) + 200_000).toISOString(),
          e: new Date(Date.parse(STARTS) + 260_000).toISOString(),
        }),
        [],
      ],
      // the database's clock and a worker's may differ: a hand that ended up to 120 s before the start is listed
      [
        'boundary',
        handRow(treated, [], {
          s: new Date(Date.parse(STARTS) - 150_000).toISOString(),
          e: new Date(Date.parse(STARTS) - 60_000).toISOString(),
        }),
        [],
      ],
      [
        'tripped',
        handRow(treated, []),
        [{ trial_id: TRIAL_ID, worker: 'w1', at: new Date(T - 5_000).toISOString() }],
      ],
      ['scope_unknown', handRow(treated, [], { sp: null }), []],
      // a bomb pot and a two-board game are outside the trial's game read: listed, never flipped
      ['scope_unknown', handRow(treated, [receiptOf(true)], { bp: true }), []],
      ['scope_unknown', handRow(treated, [], { b2: true }), []],
    ];
    for (const [state, row, trips] of cases) {
      const built = lib.exposedHands([trialRow], [row], trips, NOW, 'reach');
      expect(built.exposed.hands[treated.handId]).toEqual({ t: TRIAL_ID, s: state });
      const { line } = replay(treated, LIVE_ROWS, ReplayTrialHands.from(built.exposed, 'honour'));
      expect(line.refused).toBe('trial_state_not_recorded');
      expect(line.arms).toBeUndefined();
      // and excluded all the same
      const ex = replay(treated, LIVE_ROWS, ReplayTrialHands.from(built.exposed, 'exclude')).line;
      expect(ex.refused).toBe('trial_treated_hand');
    }
  });

  it('out of the trial: a Lightning, All-In-Or-Fold, Diamond, other-game or earlier hand is never listed', () => {
    const out = [
      handRow(treated, [], { sp: 'lightning' }),
      handRow(treated, [], { aof: true }),
      handRow(treated, [], { as: 'diamonds' }),
      handRow(treated, [], { g: 'plo6' }),
      handRow(treated, [], { g: 'nlh' }),
      handRow(treated, [], {
        s: new Date(Date.parse(STARTS) - 300_000).toISOString(),
        e: new Date(Date.parse(STARTS) - 121_000).toISOString(),
      }),
    ];
    for (const scope of ['reach', 'whole-arm'])
      for (const row of out) expect(listOf([row], scope).exposed.hands).toEqual({});
    // after a stop a hand is still listed for ten minutes (state boundary), and not after
    const stopped = {
      ...trialRow,
      stopped_at: new Date(T - 60_000).toISOString(),
      status: 'stopped',
    };
    const late = lib.exposedHands([stopped], [handRow(treated, [])], [], NOW, 'reach');
    expect(late.exposed.hands[treated.handId]).toEqual({ t: TRIAL_ID, s: 'boundary' });
    const at = (ms: number) => ({
      s: new Date(T + ms).toISOString(),
      e: new Date(T + ms + 60_000).toISOString(),
    });
    expect(
      lib.exposedHands([stopped], [handRow(treated, [], at(400_000))], [], NOW, 'reach').exposed
        .hands[treated.handId]
    ).toEqual({ t: TRIAL_ID, s: 'boundary' });
    expect(
      lib.exposedHands([stopped], [handRow(treated, [], at(700_000))], [], NOW, 'reach').exposed
        .hands
    ).toEqual({});
  });

  it('THE SCOPE IS NAMED: reach lists only hands a Horse decided in on a trial street, whole-arm lists the arm', () => {
    const flopOnly = handRow(treated, [], { st: ['preflop', 'flop'] });
    const reach = listOf([flopOnly, handRow(untreated, [], { st: ['preflop', 'flop'] })], 'reach');
    expect(reach.exposed.hands).toEqual({});
    const whole = listOf(
      [flopOnly, handRow(untreated, [], { st: ['preflop', 'flop'] })],
      'whole-arm'
    );
    // the treated one is listed although it ended on the flop; the untreated one never is
    expect(whole.exposed.hands).toEqual({ [treated.handId]: { t: TRIAL_ID, s: 'unreached' } });
    expect((whole.exposed as { scope?: string }).scope).toBe('whole-arm');
    expect((reach.exposed as { scope?: string }).scope).toBe('reach');
    // excluded under whole-arm; in honour its nodes are decided as every other (nothing in it could be flipped)
    const ex = ReplayTrialHands.from(whole.exposed, 'exclude').at(treated.handId, 'flop', 9);
    expect(ex).toMatchObject({ do: 'refuse', why: 'trial_treated_hand' });
    const ho = ReplayTrialHands.from(whole.exposed, 'honour').at(treated.handId, 'flop', 9);
    expect(ho).toMatchObject({ do: 'keep' });
    // no default, and no third word
    expect(() => lib.exposedHands([trialRow], [flopOnly], [], NOW, undefined as never)).toThrow(
      /scope must be named/
    );
    expect(() => lib.exposedHands([trialRow], [flopOnly], [], NOW, 'all' as never)).toThrow(
      /scope must be named/
    );
    const file = whole.exposed as Record<string, unknown>;
    expect(() => ReplayTrialHands.from({ ...file, scope: undefined }, 'exclude')).toThrow(
      /names no scope/
    );
    expect(() => lib.readExposed({ ...file, scope: 'some' })).toThrow(/no scope/);
  });

  it('ONE HAND, ONCE: a hand given by two span files is read once; with different facts the list is refused', () => {
    // the fault of the first version: a hand in flight at a span edge came back in both spans and the build
    // refused its own list ("is in two trials"), so any trial longer than one span stopped every amended job
    const row = handRow(treated, [receiptOf(true)]);
    const twice = lib.exposedHands(
      [trialRow],
      [row, handRow(untreated, []), { ...row }],
      [],
      NOW,
      'reach'
    );
    expect(twice.exposed.hands).toEqual({
      [treated.handId]: { t: TRIAL_ID, s: 'applied', o: ORD - 1 },
    });
    expect(twice.counts).toMatchObject({ hands: 2, duplicates: 1, exposed: 1 });
    expect(() =>
      lib.exposedHands([trialRow], [row, { ...row, n: Number(row.n) + 1 }], [], NOW, 'reach')
    ).toThrow(/given twice with different facts/);
    // and the hands SELECT takes each hand by ONE instant, its end, so two consecutive spans share none
    const sql = lib.exposedSql('2026-12-27T06:00:00Z', '2026-12-27T12:00:00Z').hands;
    expect(sql).toContain(
      "coalesce(h.ended_at, h.created_at) >= '2026-12-27T06:00:00Z'::timestamptz and coalesce(h.ended_at, h.created_at) < '2026-12-27T12:00:00Z'::timestamptz"
    );
    expect(sql).not.toMatch(/started_at, h\.created_at\) </);
  });

  it('a hand of the trial with no table id or hand number is reported, never silently unlisted', () => {
    for (const over of [{ t: null }, { n: null }, { n: 0 }, { t: 'not-a-table' }]) {
      const r = listOf([handRow(treated, [], over)]);
      expect(r.exposed.hands).toEqual({});
      expect(r.unkeyed).toHaveLength(1);
    }
    // a Hold'em hand (not the trial's game) without a key is nobody's concern
    expect(listOf([handRow(treated, [], { g: 'nlh', t: null })]).unkeyed).toEqual([]);
  });

  it('a receipt that contradicts the recomputed arm is reported, both ways', () => {
    const wrongOnTreated = listOf([handRow(treated, [{ t: TRIAL_ID, arm: 'on', ap: false }])]);
    expect(wrongOnTreated.contradictions).toHaveLength(1);
    const wrongOnUntreated = listOf([handRow(untreated, [{ t: TRIAL_ID, arm: 'off', ap: true }])]);
    expect(wrongOnUntreated.contradictions).toHaveLength(1);
    expect(
      listOf([handRow(untreated, [{ t: TRIAL_ID, arm: 'on', ap: false }])]).contradictions
    ).toEqual([]);
  });

  it('the offline arm rule is the engine rule on every key, and the constants are the engine constants', () => {
    expect(lib.TRIAL_HASH_PREFIX).toBe(OPTION_TRIAL_HASH_PREFIX);
    expect(lib.TRIAL_STALE_MS).toBe(OPTION_TRIAL_STALE_MS);
    expect([...lib.EXPOSED_STATES]).toEqual([...REPLAY_TRIAL_STATES]);
    expect([...lib.HONOURED_STATES]).toEqual([...REPLAY_TRIAL_HONOURED]);
    let on = 0;
    for (let n = 1; n <= 5000; n++) {
      const table = `00000000-0000-4000-8000-${String(n % 37).padStart(12, '0')}`;
      const fence = [table.toUpperCase(), n, 2, 9, 'x'].join(':');
      const key = optionTrialHandKeyOf({ fence, player: { seat: 2 } });
      expect(lib.trialHandKey(table.toUpperCase(), n)).toBe(key);
      for (const share of [1, 2000, 5000, 5001, 0]) {
        const engine = optionTrialTreatedOf(TRIAL_ID, key!, share);
        expect(lib.trialTreated(TRIAL_ID, key!, share)).toBe(engine);
        if (share === 5000 && engine) on++;
      }
    }
    // half the hands, within 4 SE: the rule is exercised on both arms
    expect(Math.abs(on - 2500)).toBeLessThan(4 * Math.sqrt(5000 * 0.25));
    // THE SHARED VECTORS (after the review: a unit test that compared the offline rule with itself let an arm and a
    // prefix mutation through). The ENGINE is held to the committed vectors here; the unit test holds the offline rule
    // to the same file.
    const vectors = JSON.parse(
      readFileSync(join(REPO, 'scripts/ops/horse-trial-arm-vectors.json'), 'utf8')
    ) as {
      prefix: string;
      cases: Array<{ trial: string; table: string; hand: number; share: number; on: boolean }>;
    };
    expect(vectors.prefix).toBe(OPTION_TRIAL_HASH_PREFIX);
    expect(vectors.cases.length).toBeGreaterThanOrEqual(150);
    let vOn = 0;
    for (const c of vectors.cases) {
      const key = optionTrialHandKeyOf({
        fence: [c.table, c.hand, 4, 1, 't'].join(':'),
        player: { seat: 4 },
      });
      expect(key, JSON.stringify(c)).not.toBeNull();
      expect(optionTrialTreatedOf(c.trial, key!, c.share), JSON.stringify(c)).toBe(c.on);
      if (c.on) vOn++;
    }
    expect(vOn).toBeGreaterThan(20);
    expect(vectors.cases.length - vOn).toBeGreaterThan(20);
    expect(lib.trialHandKey('not-a-table', 5)).toBeNull();
    expect(lib.trialHandKey(TABLE, 0)).toBeNull();
  });

  it('the mode is named, never defaulted, and a file of another shape is refused', () => {
    const file = listOf([handRow(treated, [])]).exposed;
    expect(() => ReplayTrialHands.from(file, undefined)).toThrow(/mode must be named/);
    expect(() => ReplayTrialHands.from(file, 'skip')).toThrow(/mode must be named/);
    expect(() => ReplayTrialHands.from({ version: 2, trials: [], hands: {} }, 'honour')).toThrow();
    expect(() => ReplayTrialHands.from({ version: 1, trials: [], hands: [] }, 'honour')).toThrow();
    expect(() =>
      ReplayTrialHands.from(
        { ...file, hands: { [treated.handId]: { t: TRIAL_ID, s: 'maybe' } } },
        'honour'
      )
    ).toThrow(/unreadable hand entry/);
    expect(() => lib.readExposed({ ...file, version: 3 })).toThrow();
    const cli = readFileSync(join(REPO, 'server/scripts/horse-memory-replay.ts'), 'utf8');
    expect(cli).toMatch(
      /--trial-hands <exposed-hands file> and --trial-treated honour\|exclude are given together/
    );
    expect(cli).toMatch(/trial: trialHands,/);
  });

  it("a job's own pull is filtered by hand id, and a record with no hand id stops the filter", () => {
    const exposed = lib.readExposed(listOf([handRow(treated, [])]).exposed);
    const records = [
      { id: treated.handId, x: 1 },
      { handId: untreated.handId },
      { hand: { handId: treated.handId.toUpperCase() }, nodes: [] },
      { hand: untreated.handId },
    ];
    const r = lib.filterRecords(records, exposed);
    expect(r.dropped).toBe(2);
    expect(r.kept).toEqual([records[1], records[3]]);
    expect(lib.filterRecords([{ a: { b: treated.handId } }], exposed, 'a.b').dropped).toBe(1);
    expect(() => lib.filterRecords([{ nothing: 1 }], exposed)).toThrow(/no readable hand id/);
  });

  it('the three SELECTs only read, and take nothing but two UTC instants', () => {
    const sql = lib.exposedSql('2026-12-27T06:00:00Z', '2026-12-28T06:00:00Z');
    for (const q of Object.values(sql)) {
      expect(q.trimStart().toLowerCase().startsWith('select ')).toBe(true);
      expect(q).not.toMatch(
        /;|\b(insert|update|delete|truncate|alter|drop|create|grant|copy|call|do)\b/i
      );
      // the trial functions that can write are never called to look
      expect(q).not.toMatch(/fn_ca_horse_option_trial/);
    }
    expect(() => lib.exposedSql("2026-12-27'; drop", '2026-12-28T06:00:00Z')).toThrow();
  });
});
