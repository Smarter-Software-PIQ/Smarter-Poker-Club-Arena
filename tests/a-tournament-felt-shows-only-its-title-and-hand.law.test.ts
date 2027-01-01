import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatTournamentTitle, tournamentTitleFromTableName } from '../src/utils/formatGameTitle';

const PAGE = readFileSync('src/pages/TablePage.tsx', 'utf8');
const felt = PAGE.slice(
  PAGE.indexOf('className="table-brand"'),
  PAGE.indexOf('// Cash tables keep the two-line masthead.')
);
const event = felt.slice(felt.indexOf('if (tableState.isTournament)'));

/* Dan 2026-12-30: "for mtt's sit n go's spins and satellites, The Title, And
   Hand Nunber have to be there. the rest can all be removed ... just the
   title, Midway Free Buy". Later that day: "the Smarter.Poker logo was removed
   from the tables. That needs to be put back. Tables should read:
   Smarter.Poker, Game Title, Hand #". Names below are read from production. */
describe('a tournament felt shows Smarter.Poker, its title and hand number (owner 2026-12-30)', () => {
  it('draws the wordmark first, on every table, with no condition around it', () => {
    expect(felt.match(/<img\b/g)).toHaveLength(1);
    expect(felt).toMatch(
      /^className="table-brand"[^>]*>\s*(?:\{\/\*[^*]*\*\/\}\s*)?<img\s+className="table-brand__logo"\s+src=\{smarterPokerLetterLogo\}/
    );
    expect(felt.indexOf('table-brand__logo')).toBeLessThan(felt.indexOf('table-brand__meta'));
  });

  it('draws exactly those two lines under it for every format', () => {
    expect(event.length).toBeGreaterThan(0);
    expect(event.match(/className="table-brand__line /g)).toHaveLength(2);
    expect(event).toContain('{tournamentEventName}</span>');
    expect(event).toContain('Hand #{tableState.handNumber}');
    expect(event).not.toMatch(/tournamentFormat|clubName|unionName|tableName|BuyIn|TypeLine|Prize/);
  });

  it('takes the title from the table name until the event row is read', () => {
    const tableRead = PAGE.indexOf(
      'setTournamentEventName((prev) => prev || tournamentTitleFromTableName(table.name))'
    );
    const eventRead = PAGE.indexOf("'TablePage.loadTableInfo_tournament_row'");
    expect(tableRead).toBeGreaterThan(0);
    expect(eventRead).toBeGreaterThan(tableRead);
    expect(PAGE.slice(eventRead)).toMatch(
      /setTournamentEventName\(\s*formatTournamentTitle\([^;]*\|\|\s*tournamentTitleFromTableName\(table\.name\)\s*\);/
    );
  });

  it.each([
    ['Midday Free Buy (NLH)', 'Midday Free Buy (NLH) - Table 38', 'Midway Free Buy'],
    ['Nightly 35K (NLH)', 'Nightly 35K (NLH) - Table 99', 'Nightly 35K'],
    [
      '40 Chip Bounty Freezeout - 1.5K GTD (NLH)',
      '40 Chip Bounty Freezeout - 1.5K GTD (NLH) - Table 1',
      '40 Chip Bounty',
    ],
    [
      'Satellite Into 100 Chip Mystery Bounty (NLH)',
      'Satellite Into 100 Chip Mystery Bounty (NLH) - Table 3',
      'Satellite Into 100 Chip Mystery Bounty',
    ],
    ['Dinner Break PLO (PLO4)', 'Dinner Break PLO (PLO4) - Final Table', 'Dinner Break PLO'],
    ['PLO4 Heads-Up 25 Turbo', 'PLO4 Heads-Up 25 Turbo', 'PLO4 Heads-Up 25 Turbo'],
    ['1 Chip Deep Stack Spin NLH', '1 Chip Deep Stack Spin NLH', '1 Chip Deep Stack Spin NLH'],
  ])('%s prints as one clean title from either source', (eventName, tableName, title) => {
    expect(formatTournamentTitle(eventName)).toBe(title);
    expect(tournamentTitleFromTableName(tableName)).toBe(title);
  });
});
