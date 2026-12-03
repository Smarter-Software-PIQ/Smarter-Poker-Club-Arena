/**
 * AN ANONYMOUS TABLE'S EVENTS NAME THE SEAT, NEVER THE PLAYER (2026-12-03).
 *
 * The live seat map has been scrubbed since 2026-08-25 (`seatIdentity`), and
 * the stored hand since 2026-12-02 (`anonymousHandRoster`). Four events that
 * every viewer of the table receives still carried the real username:
 * seat_taken, insurance_offers (the leader and every opponent), the insurance
 * decision events (accepted, declined, settled, cashed out) and all_in_equity.
 * Each now names the seat through `eventDisplayName`, the same seat name the
 * felt shows (`anonymousSeatName`), with no avatar beside it, and keeps the
 * user id. At an ordinary table each payload is exactly what it was.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (error: unknown) => String(error),
}));
vi.mock('../services/supabase/insuranceOfferLog.js', () => ({ logInsuranceOfferEvent: vi.fn() }));
vi.mock('../services/financialAlerts.js', () => ({
  raiseFinancialAlert: vi.fn(async () => ({ persisted: false, alertId: null })),
}));

import { ServerTableEngine } from './ServerTableEngine.js';
import type { Card, SeatPlayer } from '../types.js';

const here = dirname(fileURLToPath(import.meta.url));
const engines: Array<Record<string, any>> = [];

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.running = false;
    engine.insuranceEngine?.disposeAll?.();
    engine.runItTwiceEngine?.disposeAll?.();
    engine.preciseTimer?.dispose?.();
  }
});

const ROSTER = [
  { user_id: 'u-dan', seat_number: 2, username: 'DanTheMan', stack: 500, is_horse: false },
  { user_id: 'u-woo', seat_number: 5, username: 'WooWoo', stack: 700, is_horse: true },
];

function engineFor(isAnonymous: boolean) {
  const engine = new ServerTableEngine(
    `a7000000-0000-4000-8000-00000000000${isAnonymous ? 1 : 2}`
  ) as unknown as Record<string, any>;
  engines.push(engine);
  const emitted: Array<Record<string, any>> = [];
  Object.assign(engine, {
    handCount: 7,
    tableInfo: {
      game_variant: 'nlh',
      small_blind: 1,
      big_blind: 2,
      max_players: 6,
      tournament_id: null,
      game_type: 'cash',
      club_id: 'club-1',
      is_anonymous: isAnonymous,
    },
    seatedPlayers: ROSTER.map((p) => ({ ...p })),
    hub: { emitEvent: (_t: string, e: Record<string, any>) => emitted.push(structuredClone(e)) },
  });
  return { engine, emitted };
}

const card = (rank: string, suit: string) => ({ rank, suit }) as Card;
const handPlayers = (): SeatPlayer[] =>
  ROSTER.map(
    (p) =>
      ({
        seat: p.seat_number,
        user_id: p.user_id,
        username: p.username,
        stack: 0,
        bet: 0,
        totalInvested: 100,
        cards: [card('A', 'spades'), card('K', 'spades')],
        is_folded: false,
        is_all_in: true,
        is_sitting_out: false,
        is_horse: p.is_horse,
      }) as SeatPlayer
  );

function offer(playerId: string) {
  return {
    playerId,
    holeCards: [card('A', 'spades'), card('K', 'spades')],
    equity: 70,
    fullPremium: 10,
    premium: 10,
    fullInsuredAmount: 40,
    insuredAmount: 40,
    coveragePercent: 100,
    atRisk: 100,
    evCashoutAmount: 60,
    boardLength: 3,
    pricing: {},
  } as any;
}

describe('eventDisplayName', () => {
  it('returns the given name untouched at an ordinary table, null included', () => {
    const { engine } = engineFor(false);
    expect(engine.eventDisplayName(2, 'DanTheMan')).toBe('DanTheMan');
    expect(engine.eventDisplayName(2, null)).toBeNull();
  });
  it('returns the seat name at an anonymous table, and Player for an unknown seat', () => {
    const { engine } = engineFor(true);
    expect(engine.eventDisplayName(2, 'DanTheMan')).toBe('Player 2');
    expect(engine.eventDisplayName(undefined, 'DanTheMan')).toBe('Player');
    expect(engine.eventDisplayName(0, null)).toBe('Player');
  });
});

describe('seat_taken', () => {
  it('names the seat at an anonymous table and keeps the user id', () => {
    const { engine, emitted } = engineFor(true);
    engine.emitSeatTaken(ROSTER[1]);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      type: 'seat_taken',
      seat: 5,
      user_id: 'u-woo',
      username: 'Player 5',
      starting_stack: 700,
    });
    expect(JSON.stringify(emitted[0])).not.toContain('WooWoo');
    expect(emitted[0]).not.toHaveProperty('avatar_url');
  });
  it('is unchanged at an ordinary table', () => {
    const { engine, emitted } = engineFor(false);
    engine.emitSeatTaken(ROSTER[1]);
    engine.emitSeatTaken({ seat_number: 3, user_id: 'u-x', stack: 10 });
    expect(Object.keys(emitted[0])).toEqual([
      'type',
      'table_id',
      'seat',
      'user_id',
      'username',
      'starting_stack',
      'timestamp',
    ]);
    expect(emitted[0]).toMatchObject({ user_id: 'u-woo', username: 'WooWoo' });
    expect(emitted[1].username).toBeNull();
  });
});

describe('insurance_offers', () => {
  const context = () => ({
    board: [card('2', 'hearts'), card('7', 'clubs'), card('9', 'diamonds')],
    allInPlayers: handPlayers(),
    outs: [] as Card[],
  });

  it('names the leader and every opponent by seat at an anonymous table', () => {
    const { engine, emitted } = engineFor(true);
    engine.broadcastInsuranceOffers([offer('u-dan')], 200, 20, context());
    const payload = emitted.find((e) => e.type === 'insurance_offers')!;
    expect(payload.offers[0]).toMatchObject({ playerId: 'u-dan', username: 'Player 2' });
    expect(payload.offers[0].opponents).toEqual([
      expect.objectContaining({ playerId: 'u-woo', username: 'Player 5' }),
    ]);
    const wire = JSON.stringify(payload);
    expect(wire).not.toContain('DanTheMan');
    expect(wire).not.toContain('WooWoo');
    expect(wire).not.toContain('avatar');
  });

  it('carries the real names at an ordinary table', () => {
    const { engine, emitted } = engineFor(false);
    engine.broadcastInsuranceOffers([offer('u-dan')], 200, 20, context());
    const payload = emitted.find((e) => e.type === 'insurance_offers')!;
    expect(payload.offers[0].username).toBe('DanTheMan');
    expect(payload.offers[0].opponents[0].username).toBe('WooWoo');
  });

  it('falls back to the roster seat when the offer has no hand context', () => {
    const { engine, emitted } = engineFor(true);
    engine.broadcastInsuranceOffers([offer('u-woo')], 200, 20);
    expect(emitted.find((e) => e.type === 'insurance_offers')!.offers[0].username).toBe(
      'Player 5'
    );
  });
});

describe('insurance decision events', () => {
  const decide = (engine: Record<string, any>) =>
    engine.insuranceEngine.emitEvent({
      type: 'INSURANCE_DECLINED',
      tableId: engine.tableId,
      handId: 'h-1',
      playerId: 'u-dan',
      declinedForHand: true,
      source: 'player',
    });

  it('names the seat at an anonymous table and keeps the player id', () => {
    const { engine, emitted } = engineFor(true);
    decide(engine);
    const e = emitted.find((x) => x.type === 'insurance_declined')!;
    expect(e).toMatchObject({ playerId: 'u-dan', username: 'Player 2' });
    expect(JSON.stringify(e)).not.toContain('DanTheMan');
  });

  it('carries the real name at an ordinary table', () => {
    const { engine, emitted } = engineFor(false);
    decide(engine);
    expect(emitted.find((x) => x.type === 'insurance_declined')!.username).toBe('DanTheMan');
  });
});

describe('all_in_equity', () => {
  const board = [card('2', 'hearts'), card('7', 'clubs'), card('9', 'diamonds')];

  it('names every seat at an anonymous table and keeps the user ids', () => {
    const { engine, emitted } = engineFor(true);
    engine.emitAllInEquityPayload(handPlayers(), [60, 40], board, 200, 1);
    const e = emitted.find((x) => x.type === 'all_in_equity')!;
    expect(e.equities.map((q: any) => [q.userId, q.username, q.seat])).toEqual([
      ['u-dan', 'Player 2', 2],
      ['u-woo', 'Player 5', 5],
    ]);
    expect(JSON.stringify(e)).not.toMatch(/DanTheMan|WooWoo|avatar/);
  });

  it('carries the real names at an ordinary table', () => {
    const { engine, emitted } = engineFor(false);
    engine.emitAllInEquityPayload(handPlayers(), [60, 40], board, 200, 1);
    const e = emitted.find((x) => x.type === 'all_in_equity')!;
    expect(e.equities.map((q: any) => q.username)).toEqual(['DanTheMan', 'WooWoo']);
  });
});

describe('every named table event goes through eventDisplayName', () => {
  it('no table event payload reads a raw username in the four engine files', () => {
    const read = (f: string) => readFileSync(join(here, f), 'utf8');
    const dealing = read('ServerTableEngineDealing.ts');
    const runout = read('ServerTableEngineRunout.ts');
    const base = read('ServerTableEngineBase.ts');
    expect(dealing).toContain(
      'username: this.eventDisplayName(p.seat_number, p.username ?? null)'
    );
    expect(dealing).not.toMatch(/type: 'seat_taken',[\s\S]{0,200}username: p\.username/);
    expect(runout).toContain(
      "username: this.eventDisplayName(player.seat, player.username || 'Unknown')"
    );
    expect(runout).toContain(
      "username: this.eventDisplayName(valid[i].seat, valid[i].username || 'Unknown')"
    );
    expect(runout).toContain("username: this.eventDisplayName(p.seat, p.username || 'Player')");
    expect(base).toContain('const username = this.eventDisplayName(');
  });
});
