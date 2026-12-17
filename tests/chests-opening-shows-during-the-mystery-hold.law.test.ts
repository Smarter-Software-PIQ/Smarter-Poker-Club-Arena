/**
 * LAW: "CHESTS OPENING" SHOWS ON THE FELT DURING THE MYSTERY HOLD, AND GOES
 * AWAY AFTER IT (2026-12-17).
 *
 * When a Mystery Bounty reaches the money every table waits, before its next
 * deal, for the last hand still in the air, so the chests open between hands
 * everywhere. On 2026-12-17 04:10 UTC (9a651506) seven tables sat 11 to 45 s
 * that way with a "Hand-For-Hand Play" pill, or nothing at all once the bubble
 * had burst, and it read as a freeze. The wait protects the chest payouts, so
 * it stays; the engine now names it `mystery_bounty_hold` in the idle
 * snapshot's pause_owners while the hold owns the table, and the felt says
 * "Chests Opening".
 *
 * These cases run the production client path: the engine's idle payload
 * through mapEngineSnapshot into selectBoundaryHoldBanner (the selector
 * TablePage renders), across the hold and its release, and pin the engine's
 * side of the contract to the same string.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mapEngineSnapshot } from '../src/utils/mapEngineSnapshot';
import { selectBoundaryHoldBanner } from '../src/utils/boundaryHoldBanner';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

/** The engine's idle (between hands) payload for a parked tournament table. */
function idlePayload(pauseOwners: string[]) {
  return {
    table_id: 'mystery-table',
    hand_number: 41,
    pot: 0,
    community_cards: [],
    stage: 'waiting',
    dealer_seat: 1,
    current_player: null,
    server_time_ms: 5_000_000,
    pause_owners: pauseOwners,
    paused_ms: 12_000,
    players: [
      { seat: 1, user_id: 'hero', stack: 18_000 },
      { seat: 2, user_id: 'villain', stack: 22_000 },
    ],
  } as unknown as Parameters<typeof mapEngineSnapshot>[0];
}

/** What TablePage asks for this table at this moment. */
function feltBanner(
  pauseOwners: string[],
  opts: { isHandInProgress?: boolean; handForHand?: boolean; breakActive?: boolean } = {}
) {
  const mapped = mapEngineSnapshot(idlePayload(pauseOwners), 'hero', 9);
  return selectBoundaryHoldBanner({
    isTournament: true,
    isHandInProgress: opts.isHandInProgress ?? false,
    handForHand: opts.handForHand,
    pauseOwners: mapped.pauseOwners,
    breakActive: opts.breakActive ?? false,
  });
}

describe('Chests Opening shows during the mystery hold and goes away after', () => {
  it('a table parked by the mystery hold shows Chests Opening, even while the bubble is hand-for-hand', () => {
    const during = feltBanner(['fsm_paused', 'hand_for_hand', 'mystery_bounty_hold'], {
      handForHand: true,
    });
    expect(during).toMatchObject({ kind: 'chests_opening', title: 'Chests Opening' });
    expect(during?.detail).toContain('Every Table Finishes Its Hand');
    // After the bubble burst (hand-for-hand over) the hold still owns the table.
    expect(
      feltBanner(['hand_for_hand', 'mystery_bounty_hold'], { handForHand: false })
    ).toMatchObject({ kind: 'chests_opening' });
  });

  it('it goes away when the hold is released: the next hand deals, or hand-for-hand takes the felt back', () => {
    // MYSTERY BOUNTY OPEN, the table resumes: the engine republishes without the owner.
    expect(feltBanner([], { handForHand: false })).toBeNull();
    // The next hand is in the air.
    expect(feltBanner([], { isHandInProgress: true })).toBeNull();
    // Hand-for-hand still running when the chests open: its own pill, not chests.
    expect(feltBanner(['hand_for_hand'], { handForHand: true })).toMatchObject({
      kind: 'hand_for_hand',
    });
  });

  it('a table still playing its hand during the hold shows nothing over the hand', () => {
    expect(
      feltBanner(['hand_for_hand', 'mystery_bounty_hold'], { isHandInProgress: true })
    ).toBeNull();
  });

  it('a break or maintenance over the hold keeps its own screen', () => {
    expect(feltBanner(['hand_for_hand', 'mystery_bounty_hold'], { breakActive: true })).toBeNull();
    expect(feltBanner(['maintenance', 'hand_for_hand', 'mystery_bounty_hold'])).toBeNull();
  });

  it('the engine names the hold with the same string, only while the hold owns the table', () => {
    const engine = read('server/src/engine/ServerTableEngineBase.ts');
    expect(engine).toContain(
      'if (this.tournamentHoldPresentation !== null && this.handForHandPaused)\n      owners.push(this.tournamentHoldPresentation);'
    );
    expect(engine).toContain(
      "private tournamentHoldPresentation: 'mystery_bounty_hold' | null = null;"
    );
    const manager = read('server/src/tournament/TournamentManagerBase.ts');
    const hold = manager.slice(
      manager.indexOf('protected holdMysteryActivationBoundary(): void {')
    );
    expect(hold.slice(0, 1500)).toContain(
      "engine.setTournamentHoldPresentation?.('mystery_bounty_hold');"
    );
    const release = manager.slice(
      manager.indexOf('protected releaseMysteryActivationBoundary(): void {')
    );
    expect(release.slice(0, 800)).toContain(
      'for (const engine of engines) engine.setTournamentHoldPresentation?.(null);'
    );
    // A replacement dealer inherits the hold and its name.
    const replacement = manager.slice(
      manager.indexOf(
        'protected prepareManagedTableEngineForPlay(engine: ServerTableEngine): void {'
      )
    );
    expect(replacement.slice(0, 800)).toContain(
      "engine.setTournamentHoldPresentation?.('mystery_bounty_hold');"
    );
  });

  it('TablePage renders the selector from the engine pause owners', () => {
    const page = read('src/pages/TablePage.tsx');
    expect(page).toContain('const holdBanner = selectBoundaryHoldBanner({');
    expect(page).toContain('pauseOwners: tableState.pauseOwners,');
    expect(page).toContain('{holdBanner.title}');
    expect(page).toContain('data-testid={`boundary-hold-banner-${holdBanner.kind}`}');
  });
});
