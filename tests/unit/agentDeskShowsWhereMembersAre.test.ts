/**
 * The Agent Desk's player cards show where an online member is (2026-12-31),
 * with the same strip Player Management prints, from the live answer the
 * page already watches for its table strips. Read from source: the page is
 * too large to mount for one strip, and its live cards are rendered in the
 * #SmarterDesign harness.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
const page = read('src/pages/CashierTradePage.tsx');
const sheet = read('src/pages/CashierTradePage.module.css');

describe('the Agent Desk location strip', () => {
  it('reuses the shared strip and makes no request of its own', () => {
    expect(page).toContain(
      "import { PlayerLocationStrip } from '../components/club/PlayerLocationStrip';"
    );
    expect(page).toMatch(/return watchClubOnlineLocations\(cardClub, \(answer, showLocations\) =>/);
    expect(page).not.toMatch(/rpc\('ca_club_(roster_live|online_locations)'/);
  });
  it('shows nothing when the club hides locations', () => {
    expect(page).toContain('setCardLocations(showLocations ? answer : NO_CARD_LOCATIONS)');
  });
  it('prints the strip only for an online member who is not at a table, with a current report', () => {
    expect(page).toMatch(
      /!table && reported\?\.online && cardPresence\.get\(r\.userId\)\s*\? reported\s*: undefined/
    );
    expect(page).toMatch(/\) : where \? \([\s\S]{0,260}<PlayerLocationStrip/);
  });
  it('asks the watch door about the table alone for a member who is watching', () => {
    expect(page).toMatch(
      /watchRecipient\(\s*\{ table_id: where\.tableId as string, tournament_id: null \},\s*\{ userId: '', name: '' \},\s*WATCH_CLOSED_MESSAGE\s*\)/
    );
  });
  it('says Page Not Reported Yet through the shared rule, for the whole-club viewer only', () => {
    expect(page).toContain(
      "import { pageNotReported, readsWholeClubLocations } from '../lib/rosterLiveView';"
    );
    expect(page).toMatch(
      /pageNotReported\(\{\s*locationsShown: !!cardClub && cardLocationsShown,\s*wholeClub: readsWholeClubLocations\(myRole\),\s*seated: !!table,\s*online: cardPresence\.get\(r\.userId\) === true,\s*location: reported,\s*\}\)/
    );
    expect(page).toMatch(/\) : unreported \? \(\s*<PlayerLocationStrip \/>\s*\) : null\}/);
    expect(page).toContain('setCardLocationsShown(showLocations);');
  });
  it("places the strip in the table strip's own row of the card", () => {
    expect(sheet).toMatch(/& :global\(\.member-location\) \{\s*grid-area: 2\/1\/3\/-1;/);
  });
});
