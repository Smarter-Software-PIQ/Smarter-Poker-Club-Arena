/**
 * THE SPIN BUTTON IS DRAWN BEFORE THE FIRST DEAL, AND A DRAW NEVER REACHES HAND TWO (2026-12-22)
 *
 * Found by an independent replay of every hand with a person, Dec 15-22: on a
 * three-seat Spin the second hand had the wrong button in 16 of 252 starts.
 * Nine repeated hand one exactly (button 1, blinds 2 and 3: the same seat paid
 * the big blind twice, recorded pair b63601a8 -> 234a9da7) and seven jumped two
 * seats (button 1 -> 3, pair ff09bee1 -> fa23cb74: the seat due the big blind
 * paid the small blind instead).
 *
 * Cause, read from the rows and from the arithmetic below. The first button
 * is drawn by a timer (TournamentManagerBase.scheduleSpinPostReveal). The
 * timer was measured from `revealAt + spinRevealTotalMs()`, but on the normal
 * path `revealAt` is the payment anchor PLUS the lead-in while the deal hold
 * is the anchor plus the whole sequence, which already holds the lead-in. So
 * the draw was scheduled one lead-in late: 1.1 s AFTER the hold released. The
 * first hand was dealt on the lowest seat, the late draw then sat in
 * `forcedFirstButtonSeat`, and the dealing loop let a drawn button beat the
 * live rotation on hand two. In production every one of the 16 pairs has
 * hand two's button equal to `tables.first_button_seat`; over all 397
 * three-seat Spins of the week hand one missed the draw in 81 and hand two
 * then took the drawn seat in 78 of them.
 *
 * The rule pinned here:
 *   1. both post-reveal beats are measured back from the instant the engine
 *      may deal, so the draw always lands one BUTTON_DRAW_MS before it;
 *   2. a drawn first button is a FIRST button: the engine refuses a draw once
 *      a hand has been dealt at the table, and the dealing loop never lets a
 *      stored draw beat a rotation that already has a button.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  SPIN_REVEAL,
  spinPostRevealMs,
  spinRevealToDealMs,
  spinRevealTotalMs,
} from '../config/spinSpec.js';
import { spinPostRevealSchedule } from './spinPostRevealSchedule.js';

vi.mock('../services/supabase/client.js', () => ({ supabase: {}, maintenanceSupabase: {} }));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
const { ServerTableEngine } = await import('../engine/ServerTableEngine.js');

const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
const MANAGER = strip(readFileSync(join(__dirname, 'TournamentManagerBase.ts'), 'utf8'));
const DEALING = strip(
  readFileSync(join(__dirname, '..', 'engine', 'ServerTableEngineDealing.ts'), 'utf8')
);

describe('the two post-reveal beats are measured back from the deal', () => {
  it('the draw lands one BUTTON_DRAW_MS before the deal and the chips one beat earlier', () => {
    const dealAt = 1_800_000_000_000;
    const { chipsAt, buttonAt } = spinPostRevealSchedule(dealAt);
    expect(buttonAt).toBe(dealAt - SPIN_REVEAL.BUTTON_DRAW_MS);
    expect(chipsAt).toBe(dealAt - spinPostRevealMs());
    expect(chipsAt).toBeLessThan(buttonAt);
    expect(buttonAt).toBeLessThan(dealAt);
  });

  it('the retired arithmetic drew the button after the hold on the stamped-anchor path', () => {
    // stampSpinRevealAnchor: revealAt = anchor + LEAD_IN, hold = anchor + toDeal.
    const anchor = 1_800_000_000_000;
    const revealAt = anchor + SPIN_REVEAL.LEAD_IN_MS;
    const holdUntil = anchor + spinRevealToDealMs();
    const retiredButtonAt = revealAt + spinRevealTotalMs() + SPIN_REVEAL.CHIP_DROP_MS;
    // The defect, as a number: the draw was LEAD_IN - BUTTON_DRAW late.
    expect(retiredButtonAt - holdUntil).toBe(SPIN_REVEAL.LEAD_IN_MS - SPIN_REVEAL.BUTTON_DRAW_MS);
    expect(retiredButtonAt).toBeGreaterThan(holdUntil);
    // The rule: measured from the hold, the draw is inside it on every path.
    expect(spinPostRevealSchedule(holdUntil).buttonAt).toBeLessThan(holdUntil);
  });

  it('the manager schedules both beats from the instant the engines are held to', () => {
    expect(MANAGER).toMatch(
      /private scheduleSpinPostReveal\(tournament: any, dealAt: number\): void \{\s*const \{ chipsAt, buttonAt \} = spinPostRevealSchedule\(dealAt\);/
    );
    expect(MANAGER).not.toMatch(/const chipsAt = revealAt \+/);
    expect(MANAGER).toMatch(/this\.scheduleSpinPostReveal\(tournament, spinFirstDealHoldUntil\)/);
    // A draw the engine refuses is never persisted or announced as the button.
    expect(MANAGER).toMatch(/if \(engine\.setFirstButtonSeat\(seat\) === false\) \{/);
  });

  it('a stored draw cannot beat a rotation that already has a button', () => {
    expect(DEALING).toMatch(
      /const drawnIsSeated =\s*drawnButton !== null && prevButtonSeat <= 0 && sortedSeats\.includes\(drawnButton\);/
    );
  });
});

// The recorded pairs, through the real deal (the harness of
// DeadButtonEveryTableSize.test.ts: dealHand up to the HandController, then
// start(), and the posted blinds read off FORCED_BETS_POSTED).
const engines: any[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.preciseTimer.dispose();
});

const SB = 10;
const BB = 20;

function seatRow(seat: number) {
  return {
    seat_number: seat,
    user_id: `u${seat}`,
    username: `P${seat}`,
    stack: 300,
    occupancy_id: `occupancy-${seat}`,
    seat_id: `00000000-0000-4000-8000-0000000000${String(seat).padStart(2, '0')}`,
    seat_joined_at: '2026-12-17T01:51:00.000Z',
  };
}

function spinTable() {
  const engine = new ServerTableEngine('spin-first-button') as any;
  engines.push(engine);
  engine.tableInfo = {
    id: 'spin-first-button',
    game_variant: 'nlh',
    game_type: 'tournament',
    tournament_id: 'tid',
    small_blind: SB,
    big_blind: BB,
    ante: 0,
  };
  engine.takePreparedHandNumber = () => 123;
  engine.bombPotSchedPersistedJson = 'null';
  engine.disconnectEngine.isSittingOut = () => false;
  return engine;
}

async function dealOne(engine: any): Promise<[number, number | null, number]> {
  const stop = new Error('hand controller built');
  engine.fetchTimeBankExtras = () => {
    throw stop;
  };
  const players = [1, 2, 3].map(seatRow);
  engine.seatedPlayers = players;
  await expect(engine.dealHand(players)).rejects.toBe(stop);
  const hc = engine.handController;
  expect(hc, 'no HandController was built').toBeTruthy();
  const posted: Array<{ seat: number; kind: string }> = [];
  hc.onEvent((ev: any) => {
    if (ev.type === 'FORCED_BETS_POSTED') posted.push(...ev.postings);
  });
  hc.start();
  const sb = posted.find((p) => p.kind === 'sb');
  const bb = posted.find((p) => p.kind === 'bb');
  expect(bb, 'no big blind was posted').toBeTruthy();
  return [hc.getDealerSeat(), sb ? sb.seat : null, bb!.seat];
}

describe('a draw that arrives after hand one never moves hand two', () => {
  it('a draw made before the first deal is the first button, and hand two rotates', async () => {
    const engine = spinTable();
    expect(engine.setFirstButtonSeat(3)).toBe(true);
    expect(await dealOne(engine)).toEqual([3, 1, 2]);
    expect(await dealOne(engine)).toEqual([1, 2, 3]);
  });

  it.each([
    ['b63601a8 -> 234a9da7: the late draw is seat 1 (hand one repeated, big blind paid twice)', 1],
    ['ff09bee1 -> fa23cb74: the late draw is seat 3 (the button jumped two seats)', 3],
    ['the late draw is seat 2 (right by luck before, right by rule now)', 2],
  ])('%s', async (_name, lateDraw) => {
    const engine = spinTable();
    // Hand one was dealt before the draw: the lowest seat took the button.
    expect(await dealOne(engine)).toEqual([1, 2, 3]);
    // The draw arrives now. It is refused, and nothing is stored.
    expect(engine.setFirstButtonSeat(lateDraw)).toBe(false);
    expect(engine.forcedFirstButtonSeat).toBeNull();
    // Hand two: the big blind advances one seat and the button follows.
    expect(await dealOne(engine)).toEqual([2, 3, 1]);
    expect(await dealOne(engine)).toEqual([3, 1, 2]);
  });

  it('a draw left in memory by any other path still cannot beat the rotation', async () => {
    const engine = spinTable();
    expect(await dealOne(engine)).toEqual([1, 2, 3]);
    engine.forcedFirstButtonSeat = 1;
    expect(await dealOne(engine)).toEqual([2, 3, 1]);
  });
});
