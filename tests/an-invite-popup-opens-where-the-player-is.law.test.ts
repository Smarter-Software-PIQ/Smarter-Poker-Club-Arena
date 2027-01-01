import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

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
    expect(launcher).toMatch(/const element = target \? ?createPortal\(/);
    expect(launcher).toContain('document.body');
  });

  it('the page behind it is dimmed, never blurred', () => {
    for (const file of ['HeadsUpWaitingModal.css', 'OnlineFriendInvitePicker.css']) {
      expect(read(`src/components/table/${file}`), file).not.toMatch(/backdrop-filter/);
    }
  });
});
