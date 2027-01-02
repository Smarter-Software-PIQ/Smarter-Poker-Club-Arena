/**
 * A REFUSED TABLE DECISION SAYS SO (launch audit 2026-10-05). Run It Twice
 * accept and chooser answers were drawn as made before the engine answered
 * and left that way on a refusal; a refused Show Hand did nothing visible.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { showHandIsOffered } from '../../src/lib/showHandOffer';

const src = readFileSync(join(__dirname, '..', '..', 'src', 'pages', 'TablePage.tsx'), 'utf8');

function after(marker: string, needle: string): boolean {
  const at = src.indexOf(marker);
  return at > -1 && src.indexOf(needle, at) > at && src.indexOf(needle, at) - at < 900;
}

describe('a refused table decision says so', () => {
  it('a refused accept takes its check back and tells the player', () => {
    const marker = "respondToRIT(tableId, { response: 'accept' });";
    expect(after(marker, 'setRitHeroAccepted(false);')).toBe(true);
    expect(after(marker, 'prev.filter((id) => id !== userId)')).toBe(true);
    expect(after(marker, "toast?.error('Your Answer Was Not Received. Accept Again.');")).toBe(
      true
    );
  });

  it('a refused chooser decision gives the choice back and tells the player', () => {
    const marker = "reportError(result.error, 'TablePage.Chooser_decide_failed');";
    expect(after(marker, 'setRitChooserHasDecided(false);')).toBe(true);
    expect(
      after(marker, "toast?.error('Your Run It Choice Was Not Received. Choose Again.');")
    ).toBe(true);
  });

  it('an offer that already ended closes the panel and never asks for the answer again', () => {
    for (const marker of [
      "respondToRIT(tableId, { response: 'accept' });",
      "reportError(result.error, 'TablePage.Chooser_decide_failed');",
    ]) {
      expect(after(marker, 'if (result.offerOver) closeEndedRitOffer();')).toBe(true);
    }
    const close = 'const closeEndedRitOffer = () => {';
    expect(after(close, 'setShowRIT(false);')).toBe(true);
    expect(after(close, "toast?.info('The Run It Offer Has Already Ended.');")).toBe(true);
  });

  it('a refused Show Hand tells the player', () => {
    expect(
      after(
        "reportError(result.error, 'TablePage.Failed');",
        "toast?.error('Your Hand Could Not Be Shown');"
      )
    ).toBe(true);
  });
});

/* 2026-12-24: seven players a day were told "Your Hand Could Not Be Shown".
   The engine answered "No active hand": the hand was already complete, and the
   button stood until the next deal. */
describe('Show Hand is offered only while the engine can take it', () => {
  const atShowdown = { heroMucked: true, handNumber: 63259884, settlingHandNumber: null };

  it('a private hand at showdown can be shown', () => {
    expect(showHandIsOffered(atShowdown)).toBe(true);
    expect(showHandIsOffered({ ...atShowdown, settlingHandNumber: 63259883 })).toBe(true);
  });

  it('leaves once that hand is complete', () => {
    expect(showHandIsOffered({ ...atShowdown, settlingHandNumber: 63259884 })).toBe(false);
  });

  it('is not offered for a hand that is already face up', () => {
    expect(showHandIsOffered({ ...atShowdown, heroMucked: false })).toBe(false);
  });

  it('the table asks that rule before it draws the button', () => {
    const button = src.lastIndexOf('showHandIsOffered({');
    expect(button).toBeGreaterThan(-1);
    const bar = src.slice(button, src.indexOf('serverShowHand(tableId)', button));
    expect(bar.length).toBeLessThan(900);
    expect(bar).toContain('settlingHandNumber,');
    expect(bar).toContain('getPlayerAtSeat(tableState.heroSeat)?.isMucked === true');
  });
});
