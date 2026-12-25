import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { heroHasLiveHandForBreakPopup } from '../src/utils/liveHandBreakGuard';
import { sliceBetween } from './helpers/sourceWindow';

// Dan 2026-12-23: "ANY POP UPS LIKE THIS, 'LAST HAND' OR GOING ON BREAK,
// SHOULD NOT APPEAR IF A PLAYER HAS A LIVE HAND, IT SHOULD WAIT UNTIL THAT
// PLAYER FOLDS, OR THE HAND IS OVER BEFORE ANYTHING EVER POPS UP."

const src = (p: string) => readFileSync(p, 'utf8');

describe('heroHasLiveHandForBreakPopup', () => {
  it('returns true while hero holds live cards in an ongoing hand', () => {
    expect(
      heroHasLiveHandForBreakPopup({
        isHandInProgress: true,
        heroHandIsOver: false,
        heroStatus: 'active',
        heroCardCount: 2,
      })
    ).toBe(true);
    expect(
      heroHasLiveHandForBreakPopup({
        isHandInProgress: true,
        heroHandIsOver: false,
        heroStatus: 'all_in',
        heroCardCount: 4,
      })
    ).toBe(true);
  });

  it('returns false the instant hero folds', () => {
    expect(
      heroHasLiveHandForBreakPopup({
        isHandInProgress: true,
        heroHandIsOver: false,
        heroStatus: 'folded',
        heroCardCount: 2,
      })
    ).toBe(false);
  });

  it('returns false once the hand is over or no hand is in progress', () => {
    expect(
      heroHasLiveHandForBreakPopup({
        isHandInProgress: true,
        heroHandIsOver: true,
        heroStatus: 'active',
        heroCardCount: 2,
      })
    ).toBe(false);
    expect(
      heroHasLiveHandForBreakPopup({
        isHandInProgress: false,
        heroHandIsOver: false,
        heroStatus: 'active',
        heroCardCount: 2,
      })
    ).toBe(false);
  });

  it('returns false for spectators, sitting-out, or eliminated seats', () => {
    expect(
      heroHasLiveHandForBreakPopup({
        isHandInProgress: true,
        heroHandIsOver: false,
        heroStatus: 'active',
        heroCardCount: 0,
      })
    ).toBe(false);
    expect(
      heroHasLiveHandForBreakPopup({
        isHandInProgress: true,
        heroHandIsOver: false,
        heroStatus: 'sitting_out',
        heroCardCount: 2,
      })
    ).toBe(false);
    expect(
      heroHasLiveHandForBreakPopup({
        isHandInProgress: true,
        heroHandIsOver: false,
        heroStatus: 'eliminated',
        heroCardCount: 2,
      })
    ).toBe(false);
  });
});

describe('break popups are wired to defer while hero has a live hand', () => {
  it('MaintenanceBreakScreen in TablePage stays hidden while heroHasLiveHand is true', () => {
    const page = src('src/pages/TablePage.tsx');
    const block = sliceBetween(page, '<MaintenanceBreakScreen', '/>');
    expect(block).toContain('!heroHasLiveHand');
  });

  it('TablePage passes heroHasLiveHand to TableModalsLayer', () => {
    const page = src('src/pages/TablePage.tsx');
    const block = sliceBetween(page, '<TableModalsLayer', 'tableId={tableId}');
    expect(block).toContain('heroHasLiveHand={heroHasLiveHandForBreakPopup(');
  });

  it('TournamentBreakScreen in TableModalsLayer stays hidden while heroHasLiveHand is true', () => {
    const layer = src('src/components/table/TableModalsLayer.tsx');
    const block = sliceBetween(layer, '<TournamentBreakScreen', 'addOnNotice={');
    expect(block).toContain('!heroHasLiveHand');
  });
});
