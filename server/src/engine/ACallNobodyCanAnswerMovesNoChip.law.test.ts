/**
 * LAW: MAKING THE UNANSWERABLE RAISE A CALL MOVES NO CHIP (2026-12-23, beside ARaiseNobodyCanAnswerIsTheCall).
 *
 * The same hand, the same deck and the same presses are played twice: by the controller as it is, and by the
 * controller with the rule held out (menuBeforeNobodyCanAnswer.test-support.ts, the menu until 2026-12-22). Wherever
 * nobody is left who can answer, the seat presses all_in or calls. Every seat must end with the same stack and the
 * table must pay the same rake: the rule changes what is offered, priced and recorded, never where a chip goes.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { GameVariant, HandConfig, HandEvent, SeatPlayer } from '../types.js';

const deck = vi.hoisted(() => ({ seed: 1 }));
vi.mock('./CryptoRandom.js', () => {
  const next = () => {
    deck.seed = (Math.imul(deck.seed, 1_664_525) + 1_013_904_223) >>> 0;
    return deck.seed / 4_294_967_296;
  };
  return {
    secureRandom: next,
    secureRandomInt: (n: number) => Math.floor(next() * n),
    secureShuffle: (a: unknown[]) => {
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
    },
  };
});
const { HandController } = await import('./HandController.js');
const { dealWithTheMenuBeforeNobodyCanAnswer } =
  await import('./menuBeforeNobodyCanAnswer.test-support.js');

const proto = HandController.prototype as unknown as Record<string, unknown>;
const RULE = {
  noOpponentCanRespond: proto.noOpponentCanRespond,
  settleBetLevelNobodyCanAnswer: proto.settleBetLevelNobodyCanAnswer,
};
const withTheRule = () => Object.assign(proto, RULE);
afterAll(withTheRule);

const cents = (n: number) => Math.round(n * 100);
const GAMES: GameVariant[] = ['nlh', 'plo4', 'plo5', 'plo6'];

function play(seed: number) {
  let r = Math.imul(seed, 2_654_435_761) >>> 0;
  const rnd = () => {
    r = (Math.imul(r, 1_103_515_245) + 12_345) >>> 0;
    return ((r >>> 8) & 0xffff) / 65_536;
  };
  deck.seed = seed;
  const seats = 2 + Math.floor(rnd() * 4);
  const short = () => (rnd() < 0.5 ? 1 + Math.floor(rnd() * 60) : 100 + Math.floor(rnd() * 900));
  const players = Array.from(
    { length: seats },
    (_, i) =>
      ({
        seat: i + 1,
        user_id: `u${i + 1}`,
        username: `P${i + 1}`,
        stack: short(),
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as SeatPlayer
  );
  const start = players.reduce((n, p) => n + cents(p.stack), 0);
  const hc = new HandController(
    {
      tableId: 't-same-chips',
      handNumber: seed,
      gameVariant: GAMES[seed % GAMES.length],
      smallBlind: 10,
      bigBlind: 20,
      isTournament: seed % 2 === 0,
      rakeConfig:
        seed % 2 === 0
          ? { percent: 0, cap: 0, noFlopNoDrop: true }
          : { percent: 5, cap: 10, noFlopNoDrop: true },
    } as HandConfig,
    players,
    1
  );
  let complete = false;
  let runout = false;
  let fee = 0;
  let recorded: string[] = [];
  let unanswerable = 0;
  hc.onEvent((e: HandEvent) => {
    if (e.type === 'HAND_COMPLETE') {
      complete = true;
      fee = cents((e.rake ?? 0) + (e.bbjFee ?? 0));
    }
    if (e.type === 'ALL_IN_RUNOUT') runout = true;
  });
  hc.start();
  const state = () => (hc as unknown as { state: any }).state;
  for (let n = 0; n < 300 && !complete; n++) {
    if (runout) {
      runout = false;
      hc.continueRunout();
      continue;
    }
    const st = state();
    const me = st.players.find((p: SeatPlayer) => p.seat === st.currentPlayerSeat) as SeatPlayer;
    const roll = rnd();
    const alone = !st.players.some(
      (p: SeatPlayer) => p.seat !== me.seat && !p.is_folded && !p.is_sitting_out && !p.is_all_in
    );
    const owes = st.currentBet > me.bet + 0.005;
    const passive = owes ? 'call' : 'check';
    if (alone) {
      unanswerable++;
      if (!hc.performAction(me.seat, roll < 0.7 ? 'all_in' : passive)) throw new Error('refused');
    } else if (roll < 0.12 && owes) hc.performAction(me.seat, 'fold');
    else if (roll > 0.8 && hc.performAction(me.seat, 'all_in')) continue;
    else if (!hc.performAction(me.seat, passive)) throw new Error('refused');
  }
  if (!complete) throw new Error(`seed ${seed}: the hand did not finish`);
  recorded = state().actionHistory.map((a: { action: string }) => a.action);
  const stacks = state().players.map((p: SeatPlayer) => cents(p.stack)) as number[];
  return { stacks, fee, start, unanswerable, recorded };
}

describe('the unanswerable raise is recorded as a call and moves no chip', () => {
  it('2,000 hands of four games end with the same stacks and rake under the old menu and the new one', () => {
    let spots = 0;
    let renamed = 0;
    for (let seed = 1; seed <= 2000; seed++) {
      withTheRule();
      const now = play(seed);
      dealWithTheMenuBeforeNobodyCanAnswer();
      const before = play(seed);
      withTheRule();
      expect(now.stacks, `seed ${seed}`).toEqual(before.stacks);
      expect(now.fee, `seed ${seed}`).toBe(before.fee);
      for (const h of [now, before])
        expect(h.stacks.reduce((a, b) => a + b, 0) + h.fee, `seed ${seed}`).toBe(h.start);
      spots += now.unanswerable;
      if (now.recorded.join() !== before.recorded.join()) renamed++;
    }
    // The comparison met the rule: hundreds of such seats, and hands whose record it changed.
    console.info(
      `[no chip moves] ${spots} unanswerable seats, ${renamed} hands recorded otherwise`
    );
    expect(spots).toBeGreaterThan(300);
    expect(renamed).toBeGreaterThan(200);
  }, 120_000);
});

describe('a big blind all in for less than the small blind', () => {
  it('the small blind owes nothing: the hand runs out and no fold is ever offered', () => {
    withTheRule();
    deck.seed = 7;
    const mk = (seat: number, stack: number) =>
      ({
        seat,
        user_id: `u${seat}`,
        username: `P${seat}`,
        stack,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as SeatPlayer;
    const hc = new HandController(
      {
        tableId: 't-short-bb',
        handNumber: 1,
        gameVariant: 'nlh',
        smallBlind: 25,
        bigBlind: 50,
        isTournament: true,
        rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
      } as HandConfig,
      [mk(1, 580), mk(2, 20)],
      1
    );
    let ranOut = false;
    hc.onEvent((e: HandEvent) => {
      if (e.type === 'ALL_IN_RUNOUT') ranOut = true;
    });
    hc.start();
    // Nothing is owed and nobody can bet: the hand runs out at once and no turn is offered.
    expect(ranOut).toBe(true);
    expect(hc.getAuthoritativeActionState('u1')).toMatchObject({ canAct: false, toCall: 0 });
  });
});
