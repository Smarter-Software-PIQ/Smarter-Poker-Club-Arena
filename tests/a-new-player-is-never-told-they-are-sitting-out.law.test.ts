import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { mapEngineSnapshot } from '@/utils/mapEngineSnapshot';
import {
  heroSeatIsSittingOut,
  heroSeatIsWaitingForFirstDeal,
  seatIsWaitingForFirstDeal,
} from '@/lib/heroSitOutTruth';

/**
 * A NEW PLAYER IS NEVER TOLD THEY ARE SITTING OUT (Dan, 2026-12-13).
 *
 * Dan, verbatim: "WHEN YOU SIT DOWN TO A GAME, IT SHOULD NEVER EVER EVER MAKE
 * YOU CLICK, 'IM BACK' OR MAKE YOUR STATUS 'SITTING OUT' WHEN YOU FIRST JOIN A
 * GAME, THATS A BUG OR GLITCH THAT NEEDS TO GET FIXED NOW."
 *
 * WHY IT BROKE. The engine publishes every seat that holds no cards this hand
 * with `is_sitting_out: true` (`ServerTableEngine.includeOccupiedSeats`, whose
 * own comment reads "Not dealt in"). The snapshot mapper turns that flag into
 * the seat status `sitting_out`. So on the wire a player who has just bought
 * in looks exactly like a player who sat out. The client then read the status
 * as the fact, and every later repair (wait for the button, wait for the big
 * blind, a fifteen-second timer after the buy-in) was a special case laid on
 * top of the wrong reading: a player released to post on the next deal was in
 * no list, and any hand longer than fifteen seconds outlasted the timer.
 *
 * THE FIX, AND WHY IT CANNOT DRIFT BACK. The status says only "not dealt in".
 * Whether a player SAT OUT is answered by the two authorities that record a
 * sit-out and nothing else: the engine's own sit-out record
 * (`disconnect_states[id].state === 'SAT_OUT'`, written by every engine path
 * that sits a player out) and the seat row (`table_seats.is_sitting_out`).
 * Every screen that shows the hero as sitting out reads `heroIsSittingOut`,
 * and `heroIsSittingOut` reads those authorities through lib/heroSitOutTruth.
 *
 * This law pins the whole chain, from the engine's payload through the mapper
 * to the derivation, so a change at any link turns it red here, by name.
 */

const read = (path: string) => readFileSync(path, 'utf8');
const page = read('src/pages/TablePage.tsx');
const engine = read('server/src/engine/ServerTableEngine.ts');

function snapshot(players: unknown[], disconnectStates: Record<string, unknown>) {
  return {
    table_id: 't-law',
    pot: 3,
    current_bet: 2,
    stage: 'preflop',
    dealer_seat: 2,
    big_blind: 2,
    small_blind: 1,
    players,
    action_history: [],
    community_cards: [],
    side_pots: [],
    winners: [],
    disconnect_states: disconnectStates,
  } as unknown as Parameters<typeof mapEngineSnapshot>[0];
}

/** A seat exactly as includeOccupiedSeats publishes one that is not dealt in. */
const notDealtIn = (seat: number, userId: string) => ({
  seat,
  user_id: userId,
  username: userId,
  stack: 400,
  bet: 0,
  cards: [],
  is_folded: false,
  is_all_in: false,
  is_sitting_out: true,
  is_disconnected: false,
  position: '',
  is_waiting_for_button: false,
  is_waiting_for_bb: false,
});
const inHand = (seat: number, userId: string) => ({
  seat,
  user_id: userId,
  username: userId,
  stack: 398,
  bet: 2,
  cards: [
    { rank: 'A', suit: 's' },
    { rank: 'K', suit: 'h' },
  ],
  is_folded: false,
  is_all_in: false,
  is_sitting_out: false,
  is_disconnected: false,
  position: 'BB',
});

function facts(mapped: ReturnType<typeof mapEngineSnapshot>, heroId: string) {
  const hero = mapped.players.find((p) => p?.id === heroId);
  return {
    rowSaysSittingOut: false,
    seatStatus: hero?.status,
    engineSitOutState: mapped.disconnectStates[heroId]?.state,
    waitingForButton: false,
    waitingForEntryBlind: false,
  };
}

describe('a new player is never told they are sitting out', () => {
  it('the engine still publishes a not-dealt-in seat as is_sitting_out, beside its sit-out records', () => {
    /* If either of these changes, the client's reading must change with it.
       Read lib/heroSitOutTruth before you touch includeOccupiedSeats. */
    const builder = engine.slice(engine.indexOf('private includeOccupiedSeats'));
    expect(builder).toMatch(/Not dealt in\.[^\n]*\n\s*is_sitting_out: true,/);
    expect(
      engine.match(
        /disconnect_states: this\.disconnectEngine\.getFsmStatesForTable\(this\.tableId\)/g
      )?.length ?? 0
    ).toBeGreaterThanOrEqual(2);
  });

  it('through the real mapper: a hero who just sat down is joining, not sitting out', () => {
    const mapped = mapEngineSnapshot(
      snapshot([inHand(2, 'villain'), notDealtIn(5, 'hero')], {
        hero: { state: 'CONNECTED', sinceMs: 1, graceDeadlineMs: null },
        villain: { state: 'CONNECTED', sinceMs: 1, graceDeadlineMs: null },
      }),
      'hero',
      9
    );
    // The mapper still reads the wire flag as "not dealt in" ...
    expect(mapped.players.find((p) => p?.id === 'hero')?.status).toBe('sitting_out');
    // ... and the truth does not mistake that for a sit-out.
    expect(heroSeatIsSittingOut(facts(mapped, 'hero'))).toBe(false);
    expect(heroSeatIsWaitingForFirstDeal(facts(mapped, 'hero'))).toBe(true);
  });

  it('through the real mapper: a hero the engine sat out is sitting out', () => {
    const mapped = mapEngineSnapshot(
      snapshot([inHand(2, 'villain'), notDealtIn(5, 'hero')], {
        hero: { state: 'SAT_OUT', sinceMs: 1, graceDeadlineMs: null, sitOutReason: 'voluntary' },
      }),
      'hero',
      9
    );
    expect(heroSeatIsSittingOut(facts(mapped, 'hero'))).toBe(true);
  });

  it('through the real mapper: another player who just sat down is joining to the table', () => {
    const mapped = mapEngineSnapshot(
      snapshot([inHand(2, 'hero'), notDealtIn(5, 'newcomer')], {
        newcomer: { state: 'CONNECTED', sinceMs: 1, graceDeadlineMs: null },
      }),
      'hero',
      9
    );
    const seat = mapped.players.find((p) => p?.id === 'newcomer');
    expect(
      seatIsWaitingForFirstDeal({
        seatStatus: seat?.status,
        stack: seat?.stack,
        engineSitOutState: mapped.disconnectStates.newcomer?.state,
        engineRecordsPresent: Object.keys(mapped.disconnectStates).length > 0,
      })
    ).toBe(true);
  });

  it('every hero sit-out screen reads one derivation, and that derivation reads the authorities', () => {
    const derivation = page.slice(
      page.indexOf('const heroIsSittingOut ='),
      page.indexOf('const heroWaitingForFirstDeal')
    );
    expect(derivation).toContain('heroSeatIsSittingOut(heroSitOutFacts)');
    expect(derivation).toContain('heroSitsOutPerRow');
    // The roster flag alone is what told new players they were sitting out.
    expect(derivation).not.toMatch(/status === 'sitting_out'/);
    expect(page).toContain('engineSitOutState: userId ? disconnectStates[userId]?.state');
    // The tab's Sit Out / I'm Back item reads the same derivation.
    expect(page).toMatch(
      /const heroTabSittingOut = useMemo\(\(\) => \{[\s\S]{0,1200}?return heroIsSittingOut;/
    );
  });

  it('the seat and the footer say Joining and Seat Reserved while the first deal is pending', () => {
    expect(page).toContain('(displayPlayer?.isHero && heroWaitingForFirstDeal)');
    expect(page).toMatch(/seatIsWaitingForFirstDeal\(\{\s*seatStatus: displayPlayer\.status,/);
    expect(page).toMatch(/\(heroWaitingForFirstDeal && !tableState\.isTournament\)\)/);
  });

  it('the built app is checked in CI, both for the hero and for another player', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain(
      'npx playwright test -c playwright.live-turn.config.ts tests/live-turn/phone-table-layout.pw.ts'
    );
    const spec = read('tests/live-turn/phone-table-layout.pw.ts');
    expect(spec).toContain("test.describe('a player who just sat down'");
    expect(spec).toContain("test.describe('another player who just sat down'");
    expect(spec).toContain("seatHeroNotDealtIn('CONNECTED')");
    expect(spec).toContain("seatVillainNotDealtIn('SAT_OUT')");
  });
});
