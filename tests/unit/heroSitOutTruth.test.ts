import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  heroSeatIsSittingOut,
  heroSeatIsWaitingForFirstDeal,
  seatIsWaitingForFirstDeal,
  type HeroSitOutFacts,
} from '../../src/lib/heroSitOutTruth';

/**
 * Dan 2026-12-13: "WHEN YOU SIT DOWN TO A GAME, IT SHOULD NEVER EVER EVER MAKE
 * YOU CLICK, 'IM BACK' OR MAKE YOUR STATUS 'SITTING OUT' WHEN YOU FIRST JOIN A
 * GAME."
 *
 * The engine roster marks every seat that holds no cards `is_sitting_out`, so a
 * player who has just bought in arrives looking exactly like a player who sat
 * out. Only the engine's own sit-out record or the seat row may say the hero
 * sat out.
 */
const justSatDown: HeroSitOutFacts = {
  rowSaysSittingOut: false,
  seatStatus: 'sitting_out',
  engineSitOutState: 'CONNECTED',
  waitingForButton: false,
  waitingForEntryBlind: false,
};

describe('a player who just sat down is not sitting out', () => {
  it('a seat that is only not dealt in is never sitting out', () => {
    expect(heroSeatIsSittingOut(justSatDown)).toBe(false);
    expect(heroSeatIsWaitingForFirstDeal(justSatDown)).toBe(true);
  });

  it('holds with no engine record at all, however long the hand runs', () => {
    const facts = { ...justSatDown, engineSitOutState: undefined };
    expect(heroSeatIsSittingOut(facts)).toBe(false);
    expect(heroSeatIsWaitingForFirstDeal(facts)).toBe(true);
  });

  it('a missing or disconnected record is not a sit-out either', () => {
    for (const state of ['MISSING', 'DISCONNECTED'] as const) {
      expect(heroSeatIsSittingOut({ ...justSatDown, engineSitOutState: state })).toBe(false);
    }
  });

  it('the engine sit-out record makes it a sit-out', () => {
    const facts = { ...justSatDown, engineSitOutState: 'SAT_OUT' as const };
    expect(heroSeatIsSittingOut(facts)).toBe(true);
    expect(heroSeatIsWaitingForFirstDeal(facts)).toBe(false);
  });

  it('the seat row makes it a sit-out, whatever the roster says', () => {
    expect(
      heroSeatIsSittingOut({ ...justSatDown, rowSaysSittingOut: true, seatStatus: 'active' })
    ).toBe(true);
    expect(
      heroSeatIsSittingOut({
        ...justSatDown,
        rowSaysSittingOut: true,
        waitingForButton: true,
        engineSitOutState: undefined,
      })
    ).toBe(true);
  });

  it('an entrant the engine holds for the button or the blind is neither', () => {
    for (const hold of [{ waitingForButton: true }, { waitingForEntryBlind: true }]) {
      const facts = { ...justSatDown, engineSitOutState: 'SAT_OUT' as const, ...hold };
      expect(heroSeatIsSittingOut(facts)).toBe(false);
      expect(heroSeatIsWaitingForFirstDeal(facts)).toBe(false);
    }
  });

  it('a seat in the hand is not waiting for a first deal', () => {
    expect(heroSeatIsWaitingForFirstDeal({ ...justSatDown, seatStatus: 'active' })).toBe(false);
  });

  it('the table page asks this module, not the roster flag', () => {
    const page = readFileSync('src/pages/TablePage.tsx', 'utf8');
    const derivation = page.slice(
      page.indexOf('const heroIsSittingOut ='),
      page.indexOf('const heroWaitingForFirstDeal')
    );
    expect(derivation).toContain('heroSeatIsSittingOut(heroSitOutFacts)');
    expect(derivation).toContain('heroSitsOutPerRow');
    expect(derivation).not.toContain("=== 'sitting_out'");
    expect(page).toContain('engineSitOutState: userId ? disconnectStates[userId]?.state');
  });
});

describe('another player who just sat down is not sitting out either', () => {
  const newcomer = {
    seatStatus: 'sitting_out',
    stack: 400,
    engineSitOutState: 'CONNECTED' as const,
    engineRecordsPresent: true,
  };
  it('a funded seat the engine does not list as sat out is joining', () => {
    expect(seatIsWaitingForFirstDeal(newcomer)).toBe(true);
    expect(seatIsWaitingForFirstDeal({ ...newcomer, engineSitOutState: undefined })).toBe(true);
  });
  it('a seat the engine lists as sat out keeps its Sitting Out badge', () => {
    expect(seatIsWaitingForFirstDeal({ ...newcomer, engineSitOutState: 'SAT_OUT' })).toBe(false);
  });
  it('says nothing when the snapshot carried no sit-out records', () => {
    expect(seatIsWaitingForFirstDeal({ ...newcomer, engineRecordsPresent: false })).toBe(false);
  });
  it('an empty stack is a bust, not an arrival', () => {
    expect(seatIsWaitingForFirstDeal({ ...newcomer, stack: 0 })).toBe(false);
  });
  it('a seat in the hand is not waiting', () => {
    expect(seatIsWaitingForFirstDeal({ ...newcomer, seatStatus: 'active' })).toBe(false);
  });
});
