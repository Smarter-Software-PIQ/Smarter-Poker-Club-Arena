/**
 * A PER-HAND LIST REACHES THE HAND SAVE BY REFERENCE, NEVER BY A COPY TAKEN AT SETTLEMENT (2026-12-17, harden21).
 *
 * WHAT BROKE. A Horse fold that ends the hand settles it synchronously inside the accepting call: HandController
 * emits HAND_COMPLETE from performAction, and the settlement snapshot is taken in that handler, before its first
 * await. The turn loop notes the accepted decision in this hand's lists only AFTER performAction returns. Every
 * list the snapshot COPIED therefore missed the decision that gave the pot away:
 *  - decision records: 145 of 152 hand-ending postflop Horse folds lost (cash, with a person, Dec 15-16; #13505);
 *  - option receipt pointers: 0 of 64 option-changed folds kept in 14 days were the hand's last action, while
 *    after #13505 16 of 44 option-changed Horse folds are hand-ending (all-Horse hands, Dec 17);
 *  - the per-hand receipt count (same copy, same moment) and the trial receipts (same copy; no trial ran).
 * WHY NOTHING CAUGHT IT. Each list had its own law that pinned the COPY's exact text, so the defect was the law.
 *
 * THE LAW. (1) The lists are enumerated from the turn loop's own source: every `this.currentHand*` collection
 * ServerTableEngineTurns mutates is either handed to the save in the settlement snapshot as itself, or is named
 * below as turn-only and settlement never reads it. A new list added to the turn loop fails here until it is
 * classified. (2) The snapshot hands each one over by a plain `key: this.currentHandX,` line and nothing else in
 * settlement names it (no copy of any kind).
 * (3) The deal assigns new objects; nothing clears one in place. (4) The writers read them after the commit.
 * (5) Behaviour, on the REAL turn path and HandController: a fold that ends the hand, with an option receipt, a
 * trial receipt and a decision record, is in what settlement took at HAND_COMPLETE. The old copy would not be.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HandConfig, SeatPlayer } from '../types.js';

const worker = vi.hoisted(() => ({
  decideFast: vi.fn(),
  decideDeep: vi.fn(),
  commitDecisionEffects: vi.fn(async () => undefined),
  runWithDispatchBarrier: vi.fn(<T>(fn: () => T): T => fn()),
}));
vi.mock('./horseDecision/index.js', async () => ({
  ...(await vi.importActual<typeof import('./horseDecision/index.js')>('./horseDecision/index.js')),
  getLiveHorseDecisionWorker: () => worker,
}));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: vi.fn(() => ({ insert: () => ({ abortSignal: async () => ({ error: null }) }) })),
    rpc: vi.fn(() => {
      throw Error('Unexpected database RPC');
    }),
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', async () => ({
  ...(await vi.importActual<typeof import('../services/errorReporter.js')>(
    '../services/errorReporter.js'
  )),
  reportError: vi.fn(),
  reportWarning: vi.fn(),
}));

import { HandController } from './HandController.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { handOptionReceiptCounts } from './HorseHandOptionReceipts.js';
import { _resetHorseErrorLogForTests } from '../services/HorseErrorLog.js';
import { disarmBrainTelemetryForTest } from './BrainTelemetry.js';

const code = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

/** Handed to the hand save as itself by the settlement snapshot, under these keys. */
const SAVED_AS: Record<string, string> = {
  currentHandOptionReceipts: 'horseOptionReceipts',
  currentHandOptionReceiptPointers: 'horseOptionReceiptPointers',
  currentHandHorseDecisionRecords: 'horseDecisionRecords',
  currentHandTrialReceipts: 'horseTrialReceipts',
};
const SAVED = Object.keys(SAVED_AS);
/** Written by the turn loop but never saved: settlement must not read them at all. */
const TURN_ONLY: Record<string, string> = {
  currentHandVpipFloorLimps: 'handed back to the same Horse later in the hand; never written',
  currentHandTimerLog: 'timer diagnostics for the live hand; never written',
};

/**
 * Passed by the turn loop only to a READER (never mutated by it): settlement may copy these, because they are
 * complete before HAND_COMPLETE. The law checks the turn loop never calls a mutating method on them.
 */
const READ_BY_TURNS: Record<string, string> = {
  currentHandRuntimeSettings:
    'pinned at the deal; the turn loop reads it into the decision options',
  currentHandActions:
    'pushed by the controller as each action is accepted, before HAND_COMPLETE; the turn loop reads it for the journal',
};

/** Every `this.currentHand*` the turn loop changes: a method call that mutates it, or passing it to a function. */
function listsTheTurnLoopWrites(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(
    /this\.(currentHand[A-Za-z0-9]+)\.(push|add|set|delete|clear|splice|unshift|pop|shift|sort)\(/g
  ))
    out.add(m[1]);
  // passed as an argument: `fn(this.currentHandX,` or `fn(\n  this.currentHandX,` (a noteX/countX writer)
  for (const m of src.matchAll(/[A-Za-z0-9_]\(\s*this\.(currentHand[A-Za-z0-9]+)\s*[,)]/g))
    out.add(m[1]);
  return [...out].sort();
}

describe('a per-hand list reaches the hand save by reference, never by a copy taken at settlement', () => {
  it('1. every list the turn loop writes is classified: handed over as itself, or turn-only and unread by settlement', () => {
    const turns = code('engine/ServerTableEngineTurns.ts');
    const settle = code('engine/ServerTableEngineSettlement.ts');
    const written = listsTheTurnLoopWrites(turns);
    // the enumeration actually finds the lists (a broken scan must not pass vacuously)
    for (const name of SAVED) expect(written, name).toContain(name);
    for (const name of Object.keys(READ_BY_TURNS))
      expect(turns, `${name} is read-only in the turn loop`).not.toMatch(
        new RegExp(
          `this\\.${name}\\.(push|add|set|delete|clear|splice|unshift|pop|shift|sort)\\(|this\\.${name}\\s*=[^=]`
        )
      );
    for (const name of written) {
      const known =
        (SAVED as readonly string[]).includes(name) || name in TURN_ONLY || name in READ_BY_TURNS;
      expect(
        known,
        `${name} is written by the turn loop: hand it to the save in the settlement snapshot as itself, or list it as turn-only`
      ).toBe(true);
      if (name in TURN_ONLY)
        expect(settle, `${name} is turn-only, so settlement must not read it`).not.toMatch(
          new RegExp(`this\\.${name}\\b`)
        );
    }
  });

  it('2. the settlement snapshot hands each one over by a plain reference, and names it nowhere else', () => {
    const settle = code('engine/ServerTableEngineSettlement.ts');
    for (const name of SAVED) {
      const line = `${SAVED_AS[name]}: this.${name},`;
      expect(settle.split(line).length - 1, line).toBe(1);
      // the only mention of the list in settlement is that line: no copy, spread, map, fromEntries, filter
      expect(settle.match(new RegExp(`this\\.${name}\\b`, 'g')), name).toHaveLength(1);
      // and the save is handed it under the same name
      expect(settle).toContain(`${SAVED_AS[name]}: snap.${SAVED_AS[name]},`);
    }
    // plain language only: the snapshot is also evaluated outside the engine class (OriginalPayloadRetry.runtime.mjs)
    expect(settle).not.toMatch(/handHorseListsForSave/);
  });

  it('3. the deal starts NEW lists; nothing anywhere clears one in place', () => {
    const deal = code('engine/ServerTableEngineDealing.ts');
    expect(deal).toContain('this.currentHandOptionReceipts = new Map();');
    for (const name of SAVED.slice(1)) expect(deal).toContain(`this.${name} = [];`);
    for (const f of [
      'engine/ServerTableEngineBase.ts',
      'engine/ServerTableEngineDealing.ts',
      'engine/ServerTableEngineSettlement.ts',
      'engine/ServerTableEngineTurns.ts',
      'engine/ServerTableEngine.ts',
    ])
      for (const name of SAVED)
        expect(code(f), `${f} clears ${name} in place`).not.toMatch(
          new RegExp(`this\\.${name}\\.(clear\\(|splice\\(|length\\s*=[^=])`)
        );
  });

  it('4. the hand save reads them only after the commit; Lightning only after its awaited settle', () => {
    const save = code('services/supabase/handHistory.ts');
    const committed = save.indexOf('const inserted = await insertHandHistoryRow(');
    expect(committed).toBeGreaterThan(0);
    for (const read of [
      'const optionReceiptCounts',
      'void writeHorseHandReceiptPointers(handId, params.horseOptionReceiptPointers)',
      'void writeHorseDecisionRecords(',
      'trialReceiptRows(handId, params.horseTrialReceipts',
    ])
      expect(save.indexOf(read), read).toBeGreaterThan(committed);
    const host = code('lightning/LightningHandHost.ts');
    const settled = host.indexOf('const out = await this.deps.backend.settle(');
    expect(settled).toBeGreaterThan(0);
    for (const read of [
      'handOptionReceiptCounts(this.optionReceipts)',
      'handOptionReceiptPointersCopy(this.optionReceiptPointers)',
      '[...this.horseDecisionRecords]',
    ])
      expect(host.indexOf(read), read).toBeGreaterThan(settled);
  });
});

// ---- 5. Behaviour on the real turn path ------------------------------------------------------------------------

const TABLE = 'fa300000-0000-4000-8000-0000000000e7';
const TRIM = { option: 'cashDefenceTrimColdCalls', before: 'call', after: 'fold' };
const TRIAL = {
  trialId: '0b7f2c1e-4d3a-4f5b-9c6d-7e8f9a0b1c2d',
  option: 'cashDefenceTrimColdCalls',
  arm: 'on',
  treated: true,
  game: 'nlh_cash',
  before: 'call',
  after: 'fold',
  sizeChanged: false,
  applied: true,
  unread: false,
};

function harness() {
  const players = [200, 200, 200, 200].map((stack, i) => ({
    seat: i + 1,
    user_id: `fa400000-0000-4000-8000-0000000000e${i + 1}`,
    username: `Horse ${i + 1}`,
    stack,
    bet: 0,
    totalInvested: 0,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  })) as SeatPlayer[];
  const hc = new HandController(
    {
      tableId: TABLE,
      handNumber: 7,
      gameVariant: 'nlh',
      smallBlind: 1,
      bigBlind: 2,
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
    } as HandConfig,
    players,
    1
  );
  hc.start();
  const live = (hc as unknown as { state: any }).state;
  const engine = new ServerTableEngine(TABLE) as any;
  engine.running = true;
  engine.isCurrentEngine = () => true;
  engine.handCount = 7;
  engine.tableInfo = { action_time_seconds: 15, big_blind: 2, small_blind: 1, game_variant: 'nlh' };
  engine.handController = hc;
  engine.disconnectEngine = { isSittingOut: () => false, recordPlayerActed: vi.fn() };
  engine.timeBankEngine = {
    isAutoActivateEnabled: () => true,
    isArmed: () => false,
    getPlayerBank: () => null,
  };
  engine.getEngineLeaseAuthority = () => ({ verified: true, generation: '9' });
  engine.humansSeated = () => 0;
  engine.tableFormat = () => 'cash';
  engine.markProgress = vi.fn();
  return {
    engine,
    hc,
    async act() {
      const state = hc.getState();
      const seat = state.currentPlayerSeat!;
      live.players.find((p: SeatPlayer) => p.seat === seat).cards = [
        { rank: '7', suit: 'hearts' },
        { rank: '2', suit: 'diamonds' },
      ];
      const enginePlayer = state.players.find((p) => p.seat === seat)!;
      const player = {
        seat_number: seat,
        user_id: enginePlayer.user_id,
        username: enginePlayer.username,
        stack: enginePlayer.stack,
        is_horse: true,
        horse_profile: {},
      };
      engine.seatedPlayers = [player];
      engine.scheduleHorseAction(player, seat, enginePlayer, hc.getState());
      await vi.advanceTimersByTimeAsync(20_000);
      for (let i = 0; i < 4; i++) await Promise.resolve();
      return seat;
    },
  };
}

const foldReply = (snapshot: { generation: number; fence: string }, trialReceipt?: typeof TRIAL) =>
  Promise.resolve({
    type: 'FAST_RESULT',
    requestId: 41,
    planBinding: null,
    planIssueDisposition: 'no_effects',
    generation: snapshot.generation,
    fence: snapshot.fence,
    decision: { action: 'fold', thinkTime: 10 },
    rngBefore: 1,
    rngAfter: 1,
    computeMs: 0,
    governorScale: 1,
    effects: [],
    optionReceipts: [TRIM],
    ...(trialReceipt ? { trialReceipt } : {}),
  });

describe('5. a fold that ends the hand is in what settlement took at HAND_COMPLETE', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 17, 18, 0, 0) });
    vi.clearAllMocks();
    _resetHorseErrorLogForTests();
  });
  afterEach(() => {
    _resetHorseErrorLogForTests();
    disarmBrainTelemetryForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('three Horse folds, the third ends the hand: all three reach the save; a copy at HAND_COMPLETE holds two', async () => {
    const h = harness();
    // What settlement does at HAND_COMPLETE, synchronously inside the accepting call: its own snapshot lines for the
    // hand's lists, taken from the settlement source and evaluated on this engine.
    const settle = code('engine/ServerTableEngineSettlement.ts');
    const lines = SAVED.map((name) => `${SAVED_AS[name]}: this.${name},`);
    for (const l of lines) expect(settle).toContain(l);
    const takeSnapshot = new Function(`return { ${lines.join(' ')} };`) as (this: unknown) => {
      horseOptionReceipts: Map<string, number>;
      horseOptionReceiptPointers: unknown[];
      horseDecisionRecords: unknown[];
      horseTrialReceipts: unknown[];
    };
    let handedOver: ReturnType<typeof takeSnapshot> | null = null;
    let copiedTheOldWay: {
      receipts: number;
      pointers: number;
      records: number;
      trials: number;
    } | null = null;
    h.hc.onEvent((event) => {
      if (event.type !== 'HAND_COMPLETE') return;
      handedOver = takeSnapshot.call(h.engine);
      copiedTheOldWay = {
        receipts: Object.fromEntries(h.engine.currentHandOptionReceipts)[
          'cashDefenceTrimColdCalls:call>fold'
        ],
        pointers: [...h.engine.currentHandOptionReceiptPointers].length,
        records: [...h.engine.currentHandHorseDecisionRecords].length,
        trials: [...h.engine.currentHandTrialReceipts].length,
      };
    });
    for (let i = 0; i < 3; i++) {
      // a hand keeps one trial receipt, its first changed decision: here that is the fold that ends it
      worker.decideFast.mockImplementationOnce((snapshot: { generation: number; fence: string }) =>
        foldReply(snapshot, i === 2 ? TRIAL : undefined)
      );
      await h.act();
    }
    expect(h.hc.getLifecyclePhase().handCompleted).toBe(true);
    expect(handedOver).not.toBeNull();
    const lists = handedOver!;
    // the hand-ending fold was noted AFTER settlement took the lists, and it is in them
    expect(handOptionReceiptCounts(lists.horseOptionReceipts)).toEqual({
      'cashDefenceTrimColdCalls:call>fold': 3,
    });
    expect(lists.horseOptionReceiptPointers).toHaveLength(3);
    expect(lists.horseDecisionRecords).toHaveLength(3);
    expect(lists.horseTrialReceipts).toHaveLength(1);
    // the old behaviour, a copy taken at the same moment, lost exactly the decision that ended the hand
    expect(copiedTheOldWay).toEqual({ receipts: 2, pointers: 2, records: 2, trials: 0 });
    // and the next deal cannot reach the settled hand's lists
    const before = lists.horseOptionReceiptPointers;
    h.engine.currentHandOptionReceiptPointers = [];
    expect(takeSnapshot.call(h.engine).horseOptionReceiptPointers).not.toBe(before);
    expect(before).toHaveLength(3);
  });
});
