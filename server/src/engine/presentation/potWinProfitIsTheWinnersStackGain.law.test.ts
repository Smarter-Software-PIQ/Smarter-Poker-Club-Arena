/**
 * THE PROFIT ON THE WIRE IS THE CHIPS THE WINNER ACTUALLY GAINED (Dan 2026-12-17).
 *
 * The table's confetti shower plays only for 25 BB or more of profit: "ONLY
 * WHEN THE USER WINS 25 OR MORE BB (NOT INCLUDING THERE OWN CHIPS)". The client
 * computes that profit as `amount - invested` from each pot_win winner entry.
 *
 * potWinCarriesEachWinnersInvestment.test.ts pins the frame builder alone, with
 * a hand-made contribution map. Nothing drove a REAL hand through the real
 * HandController and the real engine WINNERS handler and compared the wire to
 * the money. This does, for the two shapes where "own chips" is easiest to get
 * wrong:
 *
 *  - an uncalled bet returned to the winner (it must not count as invested),
 *  - a three-way all-in with a side pot (the award is every pot share summed
 *    for that winner, and `invested` is their whole hand contribution).
 *
 * For every winner: amount - invested === final stack - starting stack. If the
 * engine ever stops sending `invested`, sends it before the uncalled bet is
 * returned, or splits a winner across entries, this fails.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../services/supabase/client.js', () => ({ supabase: {}, maintenanceSupabase: {} }));
vi.mock('../../services/errorReporter.js', () => ({ reportError: vi.fn() }));
import { HandController } from '../HandController.js';
import { ServerTableEngine } from '../ServerTableEngine.js';
import type { HandConfig, HandEvent, SeatPlayer } from '../../types.js';

const engines: any[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) {
    e.clearLooseHandTimers();
    e.preciseTimer.dispose();
    e.actionValidator.dispose();
    e.timeBankEngine.disposeAll();
    e.engineTelemetry.dispose();
  }
  vi.useRealTimers();
});

function players(stacks: number[]): SeatPlayer[] {
  return stacks.map(
    (stack, i) =>
      ({
        seat: i + 1,
        user_id: `u${i + 1}`,
        username: `P${i + 1}`,
        stack,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as SeatPlayer
  );
}

const config = {
  tableId: 't-profit',
  handNumber: 1,
  gameVariant: 'nlh',
  smallBlind: 5,
  bigBlind: 10,
  rakeConfig: { percent: 5, cap: 100, noFlopNoDrop: true },
} as HandConfig;

/** Replay the controller's own WINNERS event through the engine handler. */
async function potWinFor(hc: HandController, events: HandEvent[]) {
  const winners = events.find((e) => e.type === 'WINNERS');
  expect(winners, 'the hand produced no WINNERS event').toBeDefined();
  vi.useFakeTimers();
  const e: any = new ServerTableEngine('profit-wire');
  engines.push(e);
  e.running = true;
  e.handCount = 1;
  e.handController = hc;
  e.broadcastCurrentState = vi.fn();
  e.hub = { emitEvent: vi.fn() };
  e.currentHandShowdownResults = [];
  const done = e.handleHandEvent(winners, [], 1, false, false);
  await vi.advanceTimersByTimeAsync(10_000);
  await done;
  const frames = e.hub.emitEvent.mock.calls
    .map((call: any[]) => call[1])
    .filter((f: any) => f?.type === 'pot_win');
  expect(frames).toHaveLength(1);
  return frames[0] as { winners: Array<{ user_id: string; amount: number; invested?: number }> };
}

function stackOf(hc: HandController, userId: string) {
  return (hc as unknown as { state: { players: SeatPlayer[] } }).state.players.find(
    (p) => p.user_id === userId
  )!.stack;
}

function expectWireProfitIsStackGain(
  frame: { winners: Array<{ user_id: string; amount: number; invested?: number }> },
  hc: HandController,
  start: Record<string, number>
) {
  expect(frame.winners.length).toBeGreaterThan(0);
  // One entry per winner: the award is that winner's whole hand, every pot summed.
  expect(new Set(frame.winners.map((w) => w.user_id)).size).toBe(frame.winners.length);
  for (const w of frame.winners) {
    expect(typeof w.invested, `${w.user_id} has no invested on the wire`).toBe('number');
    const gained = Math.round((stackOf(hc, w.user_id) - start[w.user_id]) * 100) / 100;
    expect(Math.round((w.amount - w.invested!) * 100) / 100).toBe(gained);
  }
}

describe('pot_win profit equals the winner stack gain on a real hand', () => {
  it('an uncalled bet returned to the winner is not counted as their own chips', async () => {
    const hc = new HandController(config, players([1000, 1000]), 1);
    const events: HandEvent[] = [];
    hc.onEvent((ev) => events.push(ev));
    hc.start();
    hc.performAction(1, 'call', 0);
    hc.performAction(2, 'check', 0);
    hc.performAction(2, 'check', 0);
    hc.performAction(1, 'bet', 100);
    hc.performAction(2, 'fold', 0);
    expect(events.some((ev) => ev.type === 'UNCALLED_BET_RETURNED')).toBe(true);

    const frame = await potWinFor(hc, events);
    const hero = frame.winners.find((w) => w.user_id === 'u1')!;
    // 10 of the hero's own went in and stayed; the uncalled 100 came back.
    expect(hero.invested).toBe(10);
    expectWireProfitIsStackGain(frame, hc, { u1: 1000, u2: 1000 });
  });

  it('a three-way all-in with a side pot: the award sums every pot share', async () => {
    // Different stacks make a main pot and a side pot whoever wins.
    const hc = new HandController(config, players([100, 300, 1000]), 1);
    const events: HandEvent[] = [];
    hc.onEvent((ev) => events.push(ev));
    hc.start();
    const state = () =>
      (hc as unknown as { state: { currentPlayerSeat: number } }).state.currentPlayerSeat;
    for (let i = 0; i < 6 && state() > 0; i++) {
      const seat = state();
      hc.performAction(seat, seat === 3 ? 'call' : 'all_in', 0);
    }
    if (events.some((ev) => ev.type === 'ALL_IN_RUNOUT')) hc.continueRunout();
    expect(events.some((ev) => ev.type === 'HAND_COMPLETE')).toBe(true);

    const frame = await potWinFor(hc, events);
    expectWireProfitIsStackGain(frame, hc, { u1: 100, u2: 300, u3: 1000 });
  });
});
