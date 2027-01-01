/**
 * LAW (owner order December 28, 2026):
 * When a horse joins a seat-first table (Heads-Up Sit & Go or Spin) where a
 * human is waiting:
 * 1. The server announces `seat_first_buying_in` on the table hub and pauses
 *    4–9 seconds (`horseSitDownBuyInDelayMs`) before committing
 *    `fn_seat_horse_in_seat_first_game`, releasing the indicator on refusal.
 * 2. When a non-Spin seat-first Sit & Go launches, `TournamentManagerBase`
 *    holds the first deal for `SNG_FIRST_DEAL_SEATING_HOLD_MS` (3.5s) and
 *    aligns the level-1 blind clock to that hold so players see the full
 *    seated table before Hand #1 is dealt.
 * 3. `TablePage.tsx` renders `SEAT_FIRST_BUYING_IN` as `seatArrival: 'buying_in'`
 *    and continues painting `table_seats` until the first engine snapshot arrives.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SNG_FIRST_DEAL_SEATING_HOLD_MS } from '../tournament/TournamentManagerBase.js';
import { HORSE_SIT_DOWN_BUYIN_MIN_MS } from './HorseLoneTable.js';

const REPO_ROOT = resolve(__dirname, '../../..');
const read = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

describe('LAW: seat-first horse join shows Buying In and holds first SNG deal', () => {
  it('GameServer wires TournamentRecurringService.setSeatFirstBuyingInEmitter to tableStateHub.emitEvent', () => {
    const gs = read('server/src/GameServer.ts');
    expect(gs).toContain('this.tournamentRecurring.setSeatFirstBuyingInEmitter(');
    expect(gs).toContain('tableStateHub.emitEvent(tableId, payload)');
  });

  it('TournamentRecurringService stages seat_first_buying_in before fn_seat_horse_in_seat_first_game when forHuman is true', () => {
    const trs = read('server/src/services/TournamentRecurringService.ts');
    expect(trs).toContain("type: 'seat_first_buying_in'");
    expect(trs).toContain("type: 'seat_first_buying_in_release'");
    expect(trs).toContain('horseSitDownBuyInDelayMs(tableId, horseId, now)');
    expect(HORSE_SIT_DOWN_BUYIN_MIN_MS).toBeGreaterThanOrEqual(4_000);
    const stageCall = trs.indexOf('this.stageSeatFirstHorseBuyIn(');
    const rpcCall = trs.indexOf("'fn_seat_horse_in_seat_first_game'", stageCall);
    expect(stageCall).toBeGreaterThan(-1);
    expect(rpcCall).toBeGreaterThan(stageCall);
  });

  it('TournamentManagerBase holds non-Spin seat-first SNG first deal and aligns blindStartAtMs', () => {
    expect(SNG_FIRST_DEAL_SEATING_HOLD_MS).toBeGreaterThanOrEqual(3_000);
    const tmb = read('server/src/tournament/TournamentManagerBase.ts');
    expect(tmb).toContain('sngSeatingHoldUntil = Date.now() + SNG_FIRST_DEAL_SEATING_HOLD_MS;');
    expect(tmb).toContain('engine.holdDealingUntil(sngSeatingHoldUntil);');
    expect(tmb).toContain('sngSeatingHoldUntil > 0');
  });
});
