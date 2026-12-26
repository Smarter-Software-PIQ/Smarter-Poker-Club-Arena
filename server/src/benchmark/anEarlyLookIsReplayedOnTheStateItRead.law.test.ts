/**
 * LAW (PLO lead-26 worker replay35, 2026-12-25): A LIGHTNING EARLY LOOK IS REPLAYED ON THE STATE IT READ.
 *
 * WHAT BROKE. A Horse in a Lightning pool looks before its turn; a fold it is already making lands at its turn, after
 * the seats in between have acted, and the node stored with it is the state AT the turn. The guard's replay decided
 * on that stored node: fewer opponents, another price (Dec 21-25, PLO4 pool folds landing under 50 ms: 153, every one
 * a live fold, live-v-replay 85.4% against seed-v-seed 97.8%: excess +12.4% +/- 2.8). #14408 made the record say how
 * many actions the early look saw (`el`); this law holds the rebuild of that state
 * (docs/horse-root-causes.d/the-replay-priced-an-early-fold-on-the-state-at-its-turn.md).
 *
 * THE PROOF IS THE ENGINE'S OWN. Hands are played through the real HandController. Before every action, every seat
 * that is still to act is asked the early look's own question through the Lightning function that builds an early
 * look's snapshot (LightningHorse.buildLightningHorseSnapshot with earlyLook). The hand is then stored the way the
 * engine stores it (each accepted action with its public node), and for every fold that landed later, the state as of
 * the look is rebuilt from the STORED hand alone and compared with the snapshot the look really held.
 *
 *   A  the rebuilt state is the early look's own: every seat's chips and flags, the pot, the bet level, the Horse's
 *      price, raise bounds and menu, the board and the action list, on every look of 60 hands of NLH, PLO4, PLO5 and
 *      PLO6, with and without a big-blind ante; and the stored node at the turn is NOT that state (the old replay);
 *   B  through the replay job: a node whose record carries `el` is decided on the rebuilt state (the brain is handed
 *      the seats the look saw) and the line says so; without `el`, and with `el` equal to the turn, nothing changes;
 *   C  nothing is estimated: a stored hand the engine does not reproduce (one chip off in a node on the way) is
 *      refused with its reason, the stored state is replayed, and the guard still names the node as an early look.
 * The old code fails A (no rebuild) and B (the replayed state held more actions than the look saw).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HandController } from '../engine/HandController.js';
import { HorseLogic } from '../engine/HorseLogic.js';
import { HorseMind } from '../engine/HorseMind.js';
import {
  stateAt,
  type ComplaintAction,
  type ExtractedHand,
} from '../engine/HorseComplaintReplay.js';
import { buildLightningHorseSnapshot } from '../lightning/LightningHorse.js';
import type { GameState, GameVariant, HandConfig, HandEvent, SeatPlayer } from '../types.js';
import { AsOfOpponentMemory } from './ReplayOpponentMemory.js';
import { AsOfBetRead, replayJob, type ReplayLine } from './MemoryOnRealNodeReplay.js';
import { earlyLookNode } from './ReplayEarlyLookState.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const GAMES: GameVariant[] = ['nlh', 'plo4', 'plo5', 'plo6'];
const T = Date.parse('2026-12-25T12:00:00Z');

interface Look {
  seat: number;
  /** the actions the look's snapshot held (the record's `el`) */
  el: number;
  street: string;
  gs: Record<string, any>;
}

/** What a decision reads of a state, in one comparable shape. */
function view(gs: Record<string, any>) {
  const cents = (n: unknown) => (typeof n === 'number' ? Math.round(n * 100) : n);
  return {
    stage: gs.stage,
    pot: cents(gs.pot),
    currentBet: cents(gs.currentBet),
    toCall: cents(gs.toCall),
    minRaiseTo: cents(gs.minRaiseTo ?? null),
    maxRaiseTo: cents(gs.maxRaiseTo ?? null),
    legalActions: [...gs.legalActions].sort(),
    heroSeat: gs.heroSeat,
    currentPlayerSeat: gs.currentPlayerSeat,
    dealerSeat: gs.dealerSeat,
    board: (gs.communityCards ?? []).map((c: any) => `${c.rank}${c.suit}`),
    players: [...gs.players]
      .sort((a: SeatPlayer, b: SeatPlayer) => a.seat - b.seat)
      .map((p: SeatPlayer) => [
        p.seat,
        cents(p.stack),
        cents(p.bet),
        cents(p.totalInvested),
        p.is_folded === true,
        p.is_all_in === true,
      ]),
    actions: (gs.actionHistory ?? []).map((a: any) => [a.stage, a.seat, a.action, cents(a.amount)]),
  };
}
const liveOpponents = (gs: Record<string, any>) =>
  gs.players.filter((p: SeatPlayer) => p.seat !== gs.heroSeat && !p.is_folded).length;

/** One hand through the real engine: the stored hand, and every early look every waiting seat could have taken. */
function play(seed: number) {
  let r = Math.imul(seed + 1, 2_654_435_761) >>> 0;
  const rnd = () => {
    r = (Math.imul(r, 1_103_515_245) + 12_345) >>> 0;
    return ((r >>> 8) & 0xffff) / 65_536;
  };
  const variant = GAMES[seed % GAMES.length]!;
  const seats = 4 + (seed % 3);
  const bbAnte = seed % 2 === 1;
  const players = Array.from(
    { length: seats },
    (_, i) =>
      ({
        seat: i + 1,
        user_id: `p${i + 1}`,
        username: `P${i + 1}`,
        stack: 60 + Math.floor(rnd() * 300),
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as SeatPlayer
  );
  const config = {
    tableId: 't-early-look',
    handNumber: seed + 1,
    gameVariant: variant,
    smallBlind: 1,
    bigBlind: 2,
    ante: bbAnte ? 2 : 0,
    bigBlindAnte: bbAnte,
    rakeConfig: { percent: 5, cap: 6, noFlopNoDrop: true },
  } as HandConfig;
  const hc = new HandController(config, players, seats);
  const actions: ComplaintAction[] = [];
  let over = false;
  hc.onEvent((e: HandEvent) => {
    if (e.type === 'HAND_COMPLETE' || e.type === 'ALL_IN_RUNOUT') over = true;
    if (e.type === 'PLAYER_ACTION')
      actions.push({
        ord: actions.length + 1,
        seat: e.seat,
        stage: String(e.stage),
        action: e.action,
        amount: e.amount,
        userId: `p${e.seat}`,
        origin: 'horse_policy',
        ...(e.record?.isFullRaise !== undefined ? { isFullRaise: e.record.isFullRaise } : {}),
        // stored as the engine hands it over: JSON, as hand_history keeps it
        publicNode: JSON.parse(JSON.stringify(e.publicNode)),
        timestamp: T + actions.length,
      } as ComplaintAction);
  });
  hc.start();
  const state = () => (hc as unknown as { state: GameState }).state;
  const blinds = hc.getBlindSeatsSnapshot();
  const cards: Record<string, unknown> = {};
  for (const p of state().players) cards[p.user_id] = p.cards.map((c) => ({ ...c }));
  const looks: Look[] = [];
  for (let n = 0; n < 200 && !over; n++) {
    const st = state();
    const me = st.players.find((p) => p.seat === st.currentPlayerSeat)!;
    // every seat still to act asks the early look's question, exactly as the Lightning hand host does
    for (const p of st.players) {
      if (p.seat === me.seat || p.is_folded || p.is_all_in || p.is_sitting_out || p.stack <= 0)
        continue;
      try {
        const snap = buildLightningHorseSnapshot({
          hc,
          userId: p.user_id,
          seat: p.seat,
          horseProfile: undefined,
          variant,
          bigBlind: 2,
          smallBlind: 1,
          ante: bbAnte ? 2 : 0,
          bigBlindAnte: bbAnte,
          allInOrFold: false,
          actionTimeSeconds: 15,
          actions: [],
          generation: 1,
          fence: `t:${seed}:${p.seat}:1:early`,
          turnStartMs: T,
          now: T,
          earlyLook: true,
        });
        const gs = snap.gameState as unknown as Record<string, any>;
        looks.push({
          seat: p.seat,
          el: gs.actionHistory.length,
          street: gs.stage,
          gs: JSON.parse(JSON.stringify(gs)),
        });
      } catch {
        /* a seat with no decision state in this position takes no early look */
      }
    }
    const owes = st.currentBet > me.bet + 0.005;
    const rights = hc.getAuthoritativeActionState(me.user_id)!;
    const roll = rnd();
    let done = false;
    if (roll < 0.34 && owes) done = hc.performAction(me.seat, 'fold');
    else if (roll > 0.78 && rights.minRaiseTo !== null && rights.maxRaiseTo !== null) {
      const to = rnd() < 0.5 ? rights.minRaiseTo : rights.maxRaiseTo;
      done = hc.performAction(me.seat, rights.legalActions.includes('bet') ? 'bet' : 'raise', to);
    } else if (roll > 0.74 && rights.legalActions.includes('all_in'))
      done = hc.performAction(me.seat, 'all_in');
    if (!done && !hc.performAction(me.seat, owes ? 'call' : 'check'))
      throw new Error(`seed ${seed}: refused`);
  }
  // the stored hand: the forced posts beside the live actions, as hand_history lists them
  const forced: ComplaintAction[] = [];
  if (blinds?.smallBlind)
    forced.push({ ord: -1, seat: blinds.smallBlind, stage: 'preflop', action: 'sb', amount: 1 });
  if (blinds)
    forced.push({ ord: 0, seat: blinds.bigBlind, stage: 'preflop', action: 'bb', amount: 2 });
  const hand: ExtractedHand = {
    handId: `00000000-0000-4000-8000-${String(seed).padStart(12, '0')}`,
    variant,
    bigBlind: 2,
    smallBlind: 1,
    players: players.map((p) => ({ seat: p.seat, userId: p.user_id, isHorse: true })),
    horseHoleCards: cards as ExtractedHand['horseHoleCards'],
    actions: [...forced, ...actions],
  };
  return { hand, actions, looks };
}

/** Every (landed fold, earlier look of the same seat on the same street) of a played hand. */
function earlyFolds(p: ReturnType<typeof play>) {
  const out: Array<{ node: ComplaintAction; look: Look; held: number }> = [];
  p.actions.forEach((a, i) => {
    if (a.action !== 'fold') return;
    for (const look of p.looks)
      if (look.seat === a.seat && look.street === a.stage && look.el < i)
        out.push({ node: a, look, held: i });
  });
  return out;
}

describe('LAW: a Lightning early look is replayed on the state it read', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    HorseMind.reset();
  });

  it('A: the state rebuilt from the stored hand is the snapshot the early look held; the stored node is not', () => {
    let compared = 0;
    let fewerOpponentsAtTheTurn = 0;
    let anotherPriceAtTheTurn = 0;
    const games = new Set<string>();
    for (let seed = 0; seed < 60; seed++) {
      const p = play(seed);
      for (const { node, look } of earlyFolds(p)) {
        const rebuilt = earlyLookNode(p.hand, node, look.el);
        expect(
          rebuilt.ok,
          `seed ${seed} ord ${node.ord} el ${look.el}: ${JSON.stringify(rebuilt)}`
        ).toBe(true);
        if (!rebuilt.ok) continue;
        expect(rebuilt.checked).toBe(look.el + 1);
        const st = stateAt(p.hand, rebuilt.node);
        expect(view(st.gs as never), `seed ${seed} ord ${node.ord} el ${look.el}`).toEqual(
          view(look.gs)
        );
        // the old replay: the stored node, the state at the turn
        const old = stateAt(p.hand, node);
        expect(view(old.gs as never)).not.toEqual(view(look.gs));
        if (liveOpponents(old.gs as never) < liveOpponents(look.gs)) fewerOpponentsAtTheTurn++;
        if (Math.round(Number(old.gs.toCall) * 100) !== Math.round(look.gs.toCall * 100))
          anotherPriceAtTheTurn++;
        compared++;
        games.add(p.hand.variant);
      }
    }
    expect(compared).toBeGreaterThan(150);
    expect([...games].sort()).toEqual(['nlh', 'plo4', 'plo5', 'plo6']);
    // why it matters: at its turn the fold faces fewer opponents, or another price, than the look that made it
    expect(fewerOpponentsAtTheTurn).toBeGreaterThan(30);
    expect(anotherPriceAtTheTurn).toBeGreaterThan(30);
  });

  it('B: the replay job decides an early look on the rebuilt state and says so; other nodes are untouched', () => {
    const found = (() => {
      for (let seed = 0; seed < 60; seed++) {
        const p = play(seed);
        const f = earlyFolds(p).find(
          (x) =>
            x.node.stage === 'preflop' &&
            liveOpponents(stateAt(p.hand, x.node).gs as never) < liveOpponents(x.look.gs)
        );
        if (f) return { p, ...f };
      }
      throw new Error('no early fold with a seat folding in between');
    })();
    const run = (record: Record<string, unknown>) => {
      const lines: ReplayLine[] = [];
      const states: Array<Record<string, any>> = [];
      const real = HorseLogic.decide.bind(HorseLogic);
      const spy = vi.spyOn(HorseLogic, 'decide').mockImplementation(((
        ...args: Parameters<typeof real>
      ) => {
        states.push(args[1] as never);
        return real(...args);
      }) as never);
      replayJob(
        {
          hands: [
            {
              hand: found.p.hand,
              nodes: [
                { seat: found.node.seat, street: found.node.stage, ord: found.node.ord, record },
              ],
            },
          ],
        },
        [],
        {
          seeds: [1, 7],
          memory: { history: new AsOfOpponentMemory([]), betRead: new AsOfBetRead([]), hud: null },
          onLine: (l) => lines.push(l),
        }
      );
      spy.mockRestore();
      return { line: lines[0]!, states };
    };
    const early = run({ a: 'fold', el: found.look.el });
    expect(early.line.error).toBeUndefined();
    expect(early.line.earlyLook).toEqual({
      saw: found.look.el,
      replayed: found.look.el,
      atTurn: found.held,
      checked: found.look.el + 1,
    });
    expect(early.states.length).toBeGreaterThan(0);
    const want = view(found.look.gs);
    for (const gs of early.states) {
      const got = view(gs);
      expect(got.players).toEqual(want.players);
      expect([got.pot, got.currentBet, got.toCall, got.minRaiseTo, got.maxRaiseTo]).toEqual([
        want.pot,
        want.currentBet,
        want.toCall,
        want.minRaiseTo,
        want.maxRaiseTo,
      ]);
      expect(got.legalActions).toEqual(want.legalActions);
      expect(got.actions).toEqual(want.actions);
    }
    // the line keeps the fold's own place in the hand: the guard joins it to the live record by that ordinal
    expect(early.line.ord).toBe(found.node.ord);
    // no `el`, or a look taken on its turn: the stored node, as before
    const onTurn = run({ a: 'fold', el: found.held });
    expect(onTurn.line.earlyLook).toEqual({ saw: found.held, replayed: found.held });
    const plain = run({ a: 'fold' });
    expect(plain.line.earlyLook).toBeUndefined();
    expect(view(plain.states[0]!).players).toEqual(view(onTurn.states[0]!).players);
    expect(view(plain.states[0]!).players).not.toEqual(want.players);
  });

  it('C: a stored hand the engine does not reproduce is refused, replayed as stored, and still named', () => {
    const p = play(3);
    const f = earlyFolds(p).find((x) => x.look.el >= 1)!;
    expect(f).toBeDefined();
    // one chip off in the pot of a node on the way
    const broken: ExtractedHand = {
      ...p.hand,
      actions: p.hand.actions.map((a) =>
        a.ord === p.actions[0]!.ord
          ? { ...a, publicNode: { ...a.publicNode!, pot: a.publicNode!.pot + 1 } }
          : a
      ),
    };
    const refused = earlyLookNode(broken, f.node, f.look.el);
    expect(refused.ok).toBe(false);
    expect(refused.ok ? '' : refused.reason).toMatch(/the engine differs at action \d+: pot /);
    // not an earlier state, no stored state, and what the rebuild does not deal: each refused, never guessed
    expect(earlyLookNode(p.hand, f.node, f.held)).toMatchObject({ ok: false });
    expect(earlyLookNode(p.hand, f.node, -1)).toMatchObject({ ok: false });
    expect(earlyLookNode(p.hand, { ...f.node, publicNode: undefined }, 0)).toMatchObject({
      ok: false,
    });
    const straddled = {
      ...p.hand,
      actions: [
        { ord: -2, seat: 3, stage: 'preflop', action: 'straddle', amount: 4 } as ComplaintAction,
        ...p.hand.actions,
      ],
    };
    expect(earlyLookNode(straddled, f.node, f.look.el)).toMatchObject({
      ok: false,
      reason: 'a post the rebuild does not deal',
    });
    const lines: ReplayLine[] = [];
    replayJob(
      {
        hands: [
          {
            hand: broken,
            nodes: [
              {
                seat: f.node.seat,
                street: f.node.stage,
                ord: f.node.ord,
                record: { a: 'fold', el: f.look.el },
              },
            ],
          },
        ],
      },
      [],
      {
        seeds: [1],
        memory: { history: new AsOfOpponentMemory([]), betRead: new AsOfBetRead([]), hud: null },
        onLine: (l) => lines.push(l),
      }
    );
    expect(lines[0]!.error).toBeUndefined();
    expect(lines[0]!.earlyLook).toMatchObject({ saw: f.look.el, replayed: f.held });
    expect(lines[0]!.earlyLook!.refused).toMatch(/the engine differs/);
    // the guard: a node whose two counts differ keeps the early-look label; a rebuilt one has its own
    const py = read('scripts/ops/horse-option-guard-replay.py');
    expect(py).toContain("if isinstance(el, dict) and el.get('saw') != el.get('replayed')");
    expect(py).toContain('EARLY_LOOK_REBUILT_LABEL');
  });

  it('D: the rebuild is replay tooling only: no Lightning source and no engine source reads it', () => {
    for (const f of [
      'server/src/lightning/LightningHorse.ts',
      'server/src/lightning/LightningHandHost.ts',
      'server/src/engine/HandController.ts',
      'server/src/engine/HorseLogic.ts',
      'server/src/engine/horseDecision/workerRuntime.ts',
    ])
      expect(read(f), f).not.toMatch(/ReplayEarlyLookState|earlyLookNode/);
  });
});
