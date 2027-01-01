import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { shareOutcomeLine, type ShareOutcome } from '../src/lib/share';

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');

/**
 * Dan, 2027-01-01: "INVITE LINKS FOR SIT N GO'S AND SPINS IS NOT WORKING, IT
 * JUST SILENTLY FAILS" and "IT MAKES THE PAGE BLURRY, INSTEAD OF A SOLID POP UP
 * TO SHARE AND INVITE, IT SHOULD ALSO BE A 'SHARE WITH PLAYER' WHERE YOU CAN
 * SHARE WITH A UPLINE OR DOWNLINE".
 */
describe('an invite popup opens where the player is', () => {
  it('a modal dialog stays fixed to the screen after the popup chassis positions it', () => {
    const css = read('src/styles/metallic-popups.css');
    const chassis = css.indexOf("[class$='-dialog']");
    const relative = css.indexOf('position: relative', chassis);
    const fixed = css.search(/:where\(dialog:modal\)\s*\{\s*position:\s*fixed;/);
    expect(chassis).toBeGreaterThan(-1);
    expect(relative).toBeGreaterThan(chassis);
    // Same specificity as the chassis rule, so it has to come after it.
    expect(fixed).toBeGreaterThan(relative);
  });

  it('the Sit N Go body row lets a tap reach the Invite printed above it', () => {
    const css = read('src/components/lobby/PremiumMttRows.css').replace(/\s+/g, ' ');
    const row =
      '.has-premium-chassis tbody tr[data-board-scene]:has(.lt-tournament-heading__guarantee--invite) + tr[data-kind][data-id]';
    const through = css.indexOf(`${row} { pointer-events: none; }`);
    const ownHitArea = css.indexOf('pointer-events: auto; isolation: auto;');
    expect(ownHitArea).toBeGreaterThan(-1);
    expect(through).toBeGreaterThan(ownHitArea);
    expect(css).toContain(`${row} > td { pointer-events: auto; }`);
  });

  it('the invite popup is mounted on the body, outside the card it was opened from', () => {
    const launcher = read('src/hooks/usePrivateGameInviteLauncher.tsx').replace(/\s+/g, ' ');
    // Both popups: the one that holds a seat and Invite To Game.
    expect(launcher.match(/createPortal\(/g)).toHaveLength(2);
    expect(launcher).toContain('document.body');
  });

  it('every Invite button opens the one popup, and none opens a bare share sheet', () => {
    for (const file of [
      'src/components/lobby/LobbyTable.tsx',
      'src/components/lobby/GameLobbyPanel.tsx',
      'src/components/tournament/TournamentLobbyCard.tsx',
      'src/pages/TournamentPage.tsx',
      'src/pages/tournament/TournamentDetails.tsx',
    ]) {
      const code = read(file);
      expect(code, file).toMatch(/usePrivateGameInviteLauncher\(/);
      expect(code, file).toMatch(/\binvite\(\{\s*target:/);
      expect(code, file).not.toMatch(/gameInviteUrl\(/);
    }
    // A closed or refused sheet is answered: one sentence for every outcome there is.
    const share = read('src/lib/share.ts');
    const outcomes = [...share.match(/type ShareOutcome = ([^;]+);/)![1].matchAll(/'(\w+)'/g)];
    for (const [, outcome] of outcomes)
      expect(shareOutcomeLine(outcome as ShareOutcome).length, outcome).toBeGreaterThan(10);
  });

  it('the popup says what happened itself: a toast would sit behind it', () => {
    for (const file of [
      'PrivateGameInviteModal.tsx',
      'OnlineFriendInvitePicker.tsx',
      'HeadsUpWaitingModal.tsx',
    ])
      expect(read(`src/components/table/${file}`), file).toContain('shareOutcomeLine(');
    expect(read('src/components/table/PrivateGameInviteModal.tsx')).not.toContain('onNotify');
  });

  it('the real tap test of every lobby card runs on every pull request, in both engines', () => {
    const spec = 'every-button-on-a-lobby-card-takes-a-tap';
    expect(read('.github/workflows/ci.yml')).toContain(`tests/e2e/css/${spec}.spec.ts`);
    expect(read('playwright.config.ts')).toMatch(new RegExp(`testMatch:\\s*/[^\\n]*${spec}`));
  });

  it('the page behind it is dimmed, never blurred', () => {
    for (const file of ['HeadsUpWaitingModal.css', 'OnlineFriendInvitePicker.css']) {
      expect(read(`src/components/table/${file}`), file).not.toMatch(/backdrop-filter/);
    }
  });
});
