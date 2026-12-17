/**
 * VIEW GAME PICKS FROM THE LIVE LOBBY (2026-12-17).
 *
 * The production check "View Game opens four spectator games while preserving
 * the lobby page" read the cash catalogue once, planned four table ids, then
 * spent minutes opening them one by one. Production's live cash tables open
 * and close while it runs: table 3e274e34 (PLO5 1.00/2.00 Lightning Games)
 * closed at 20:20:40 UTC, and the third page's click waited 120 s for its row
 * (post-deploy run 50145038145). The check failed on every such close.
 *
 * Each page now takes the game from the rows the lobby shows at that moment:
 * the planned one if it is still live, otherwise the first live game not yet
 * opened, so a closing table can never fail it and no page opens twice.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const spec = readFileSync(resolve(__dirname, 'e2e/production-mobile-lobby-chrome.spec.ts'), 'utf8');
const start = spec.indexOf(
  "test('View Game opens four spectator games while preserving the lobby page'"
);
const body = spec.slice(start, spec.indexOf('\n  });\n', start));

describe('View Game picks from the live lobby', () => {
  it('exists once', () => {
    expect(start).toBeGreaterThan(0);
  });

  it('never looks up a planned row by id alone', () => {
    expect(body).not.toContain('tr[data-id="${ids[i]}"]');
    expect(body).not.toContain('[data-tabid="${ids[i]}"]');
    expect(body).not.toContain('pressCashSpectatorAction(page, panel, ids[i]');
  });

  it('reads the rows this lobby shows now, skipping games already opened', () => {
    expect(body).toContain('const opened: string[] = [];');
    expect(body).toContain('.locator(`${CASH_TABLE_CARD_SELECTOR}:visible`)');
    expect(body).toContain('!opened.includes(id as string)');
    expect(body).toContain('pick = planned && live.includes(planned) ? planned : live[0];');
    expect(body).toContain('opened.push(pick!);');
  });

  it('opens and checks the game it picked', () => {
    expect(body).toContain('const row = lobby.locator(`tr[data-id="${pick!}"]:visible`);');
    expect(body).toContain('pressCashSpectatorAction(page, panel, pick!, testInfo)');
    expect(body).toContain('actionBar.locator(`[data-tabid="${pick!}"]`)');
  });
});
