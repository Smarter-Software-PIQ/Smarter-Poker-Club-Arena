/**
 * Tournament add-on instant stack update regression & wiring guard (Dan 2026-12-27).
 *
 * When a player confirms an add-on inside any tournament, `process_tournament_rebuy`
 * atomically credits `table_seats.stack` and returns `purchase.newStack`. The hero's
 * stack on the table must update immediately upon Accept — never waiting for the
 * add-on period to close — and must not be overwritten back to the old stack by a
 * stale pre-add-on idle snapshot before the engine catches up or a new hand starts.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyConfirmedAddOnStackToPlayers,
  createConfirmedAddOnStackHold,
  reconcileConfirmedAddOnStackOnSnapshot,
} from '../../src/utils/confirmedAddOnStack';

describe('confirmed tournament add-on stack helper', () => {
  it('updates the hero stack immediately without mutating other seats', () => {
    const players = [
      { id: 'hero-1', seat: 1, stack: 15_000 },
      { id: 'villain-2', seat: 2, stack: 22_000 },
      null,
    ];
    const next = applyConfirmedAddOnStackToPlayers(players, 'hero-1', 35_000);
    expect(next).not.toBe(players);
    expect(next[0]).toEqual({ id: 'hero-1', seat: 1, stack: 35_000 });
    expect(next[1]).toBe(players[1]);
    expect(next[2]).toBeNull();
  });

  it('never decreases a stack that is already at or above the confirmed add-on stack', () => {
    const players = [{ id: 'hero-1', seat: 1, stack: 40_000 }];
    const next = applyConfirmedAddOnStackToPlayers(players, 'hero-1', 35_000);
    expect(next).toBe(players);
    expect(next[0].stack).toBe(40_000);
  });

  it('preserves the confirmed add-on stack across stale pre-add-on idle snapshots', () => {
    const hold = createConfirmedAddOnStackHold({
      tournamentId: 'tour-1',
      userId: 'hero-1',
      newStack: 35_000,
      handNumber: 12,
    });
    expect(hold).toEqual({
      tournamentId: 'tour-1',
      userId: 'hero-1',
      stack: 35_000,
      handNumber: 12,
    });

    const staleIdle = reconcileConfirmedAddOnStackOnSnapshot(hold, {
      tournamentId: 'tour-1',
      userId: 'hero-1',
      isHandInProgress: false,
      handNumber: 12,
      heroStack: 15_000,
    });
    expect(staleIdle).toEqual({ nextHold: hold, displayStack: 35_000 });
  });

  it('clears the hold as soon as the engine snapshot catches up, a live hand starts, or a newer hand arrives', () => {
    const hold = createConfirmedAddOnStackHold({
      tournamentId: 'tour-1',
      userId: 'hero-1',
      newStack: 35_000,
      handNumber: 12,
    });

    // Engine snapshot caught up with the add-on chips
    expect(
      reconcileConfirmedAddOnStackOnSnapshot(hold, {
        tournamentId: 'tour-1',
        userId: 'hero-1',
        isHandInProgress: false,
        handNumber: 12,
        heroStack: 35_000,
      })
    ).toEqual({ nextHold: null, displayStack: null });

    // Live hand started — engine owns live betting stacks
    expect(
      reconcileConfirmedAddOnStackOnSnapshot(hold, {
        tournamentId: 'tour-1',
        userId: 'hero-1',
        isHandInProgress: true,
        handNumber: 12,
        heroStack: 15_000,
      })
    ).toEqual({ nextHold: null, displayStack: null });

    // Newer hand number arrived
    expect(
      reconcileConfirmedAddOnStackOnSnapshot(hold, {
        tournamentId: 'tour-1',
        userId: 'hero-1',
        isHandInProgress: false,
        handNumber: 13,
        heroStack: 34_800,
      })
    ).toEqual({ nextHold: null, displayStack: null });

    // Different tournament or user
    expect(
      reconcileConfirmedAddOnStackOnSnapshot(hold, {
        tournamentId: 'tour-2',
        userId: 'hero-1',
        isHandInProgress: false,
        handNumber: 12,
        heroStack: 15_000,
      })
    ).toEqual({ nextHold: null, displayStack: null });
  });

  it('rejects invalid hold inputs', () => {
    expect(
      createConfirmedAddOnStackHold({
        tournamentId: '',
        userId: 'hero-1',
        newStack: 35_000,
        handNumber: 1,
      })
    ).toBeNull();
    expect(
      createConfirmedAddOnStackHold({
        tournamentId: 'tour-1',
        userId: 'hero-1',
        newStack: 0,
        handNumber: 1,
      })
    ).toBeNull();
    expect(
      createConfirmedAddOnStackHold({
        tournamentId: 'tour-1',
        userId: 'hero-1',
        newStack: Number.NaN,
        handNumber: 1,
      })
    ).toBeNull();
  });
});

describe('TablePage add-on instant stack wiring contract', () => {
  const tablePage = readFileSync(resolve(process.cwd(), 'src/pages/TablePage.tsx'), 'utf8');

  it('applies purchase.newStack immediately inside confirmTournamentAddOn and guards idle snapshots', () => {
    const confirmIdx = tablePage.indexOf('const confirmTournamentAddOn = async');
    expect(confirmIdx).toBeGreaterThan(-1);
    const confirmBlock = tablePage.slice(confirmIdx, confirmIdx + 2400);
    expect(confirmBlock).toContain('purchase.newStack');
    expect(confirmBlock).toContain('applyConfirmedAddOnStackToPlayers');
    expect(confirmBlock).toContain('createConfirmedAddOnStackHold');
    expect(confirmBlock).toContain("masterBus.emit('TOURNAMENT_ADDON'");
    expect(confirmBlock).toContain('requestEngineSnapshot()');

    expect(tablePage).toContain('reconcileConfirmedAddOnStackOnSnapshot(');
    expect(tablePage).toContain('confirmedAddOnStackRef.current = null;');
  });
});
