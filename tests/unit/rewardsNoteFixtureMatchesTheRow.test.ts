import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/* #15199 put the player's picture in front of the name in every named payout
   row and styled the row around it, but the browser fixture that measures the
   note post-it kept the old row. Its checks then failed on every later pull
   request, for a row no player sees. The browser suite did not run on that
   change, so the match is also checked here, in the suite that always runs. */
const read = (path: string) => readFileSync(path, 'utf8');
const beforeEachName = (source: string, mark: string) =>
  source
    .split(mark)
    .slice(0, -1)
    .map((before) => before.slice(-260));

describe('the payout rows the note post-it is measured in', () => {
  it('draw the picture before every noted name on the Rewards tab', () => {
    const rows = beforeEachName(
      read('src/components/tournament/details/RewardsTab.tsx'),
      '{noteMark('
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const row of rows) expect(row).toMatch(/\{avatar\(\w+\)\}\s*<span className="tl-name/);
  });

  it('draw it in the same place in the browser fixture', () => {
    const fixture = read('tests/e2e/support/noteMarkerSurfaces/tournament.tsx');
    const rewards = fixture.slice(
      fixture.indexOf('<Surface id="rewards-satellite">'),
      fixture.indexOf('<Surface id="unions">')
    );
    const rows = beforeEachName(rewards, '{mark(noted)}');
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row).toMatch(/\{rewardAvatar\}\s*<span className="tl-name/);
  });
});
