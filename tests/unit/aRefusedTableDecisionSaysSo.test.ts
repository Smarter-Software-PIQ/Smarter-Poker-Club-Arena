/**
 * A REFUSED TABLE DECISION SAYS SO (launch audit 2026-10-05). Run It Twice
 * accept and chooser answers were drawn as made before the engine answered
 * and left that way on a refusal; a refused Show Hand did nothing visible.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RIT_OFFER_CLOSED, respondToRIT } from '../../src/services/GameServerAPI';
import { showHandIsOffered } from '../../src/lib/showHandOffer';

const LOGIN = vi.hoisted(
  () => `e30.${btoa(JSON.stringify({ sub: 'u1', session_id: 's1', exp: 4102444800 }))}.sig`
);
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: { access_token: LOGIN } } }) },
  },
  getAuthUser: async () => ({ id: 'u1' }),
}));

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

  // 2026-12-31: four players were told "Accept Again" for an offer that had ended.
  it('an offer that closed is said to have closed, never "Accept Again"', async () => {
    localStorage.setItem('smarter-poker-auth', JSON.stringify({ access_token: LOGIN }));
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ success: false, error: 'No active Run It Twice offer' }), {
            status: 400,
          })
      )
    );
    try {
      const answer = await respondToRIT('t1', { response: 'accept' });
      expect(answer).toMatchObject({ success: false, code: RIT_OFFER_CLOSED });
    } finally {
      vi.unstubAllGlobals();
    }
    for (const call of ["{ response: 'accept' }", '{ runs }']) {
      const marker = `respondToRIT(tableId, ${call});`;
      expect(after(marker, 'if (result.code === RIT_OFFER_CLOSED)')).toBe(true);
      expect(after(marker, 'setShowRIT(false);')).toBe(true);
    }
  });

  it('a refused chooser decision gives the choice back and tells the player', () => {
    const marker = "reportError(result.error, 'TablePage.Chooser_decide_failed');";
    expect(after(marker, 'setRitChooserHasDecided(false);')).toBe(true);
    expect(
      after(marker, "toast?.error('Your Run It Choice Was Not Received. Choose Again.');")
    ).toBe(true);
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
