/**
 * The Agent Desk carries Player Management's live extras (2027-01-01): the
 * Needs Attention tags, the multi-table roll-up and the four live keys, from
 * the same lib functions and the same components, never copies. The desk is
 * money-critical, so what it must NOT do is pinned too: no key is pressed by
 * default, and a key narrows the very list the hidden-selection guard reads.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LiveSeat } from '../../src/lib/clubLiveSeats';
import type { MemberLocation } from '../../src/lib/memberLocation';
import { deskAttention, deskLiveStates, deskRowId } from '../../src/lib/deskLiveView';
import { filterByLiveBy, liveFilterCountsBy } from '../../src/lib/rosterLiveView';

const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
const desk = read('src/pages/CashierTradePage.tsx');
const roster = read('src/pages/ClubMembersPage.tsx');
const sheet = read('src/pages/CashierTradePage.module.css');

const seat = (user_id: string, extra: Partial<LiveSeat> = {}): LiveSeat => ({
  user_id,
  table_id: `t-${user_id}`,
  tournament_id: null,
  name: 'PLO Madness',
  stakes: '0.50/1',
  is_tournament: false,
  alias: user_id,
  username: user_id,
  avatar_url: null,
  ...extra,
});
const at = (page: string, online = true): MemberLocation => ({
  label: `Club Arena \u00b7 ${page}`,
  area: 'Club Arena',
  page,
  detail: null,
  tableId: null,
  tableName: null,
  idleSeconds: 0,
  online,
  seenAt: 0,
});
const rows = ['amy', 'bob', 'cal', 'dee', 'eve', 'fay'].map((userId) => ({
  userId,
  chipBalance: userId === 'eve' ? 0 : 25,
}));
const NOW = 1_000_000_000;
const seats = new Map<string, LiveSeat[]>([
  ['amy', [seat('amy', { stack: 150, buyIn: 100, bigBlind: 1, seatedAt: NOW - 3_600_000 })]],
  ['bob', [seat('bob', { stack: 50, buyIn: 400, bigBlind: 1, seatedAt: NOW - 3_600_000 })]],
  ['cal', [seat('cal', { tournament_id: 'ev', is_tournament: true })]],
]);
const locations = new Map<string, MemberLocation>([
  ['dee', at('Lobby')],
  ['eve', at('Cashier')],
  ['fay', at('Lobby', false)],
]);

describe('the desk reads its own list with the roster rules', () => {
  const states = deskLiveStates(rows, seats, locations);
  const flags = deskAttention(rows, states, locations, NOW, () => true);
  it('counts the four keys over the listed rows', () => {
    expect(liveFilterCountsBy(rows, deskRowId, states, flags)).toEqual({
      cash: 2,
      tournaments: 1,
      browsing: 2,
      attention: 2,
    });
  });
  it('tags a stuck seat and an empty wallet at the Cashier', () => {
    expect(Object.fromEntries(flags)).toEqual({ bob: 'stuck', eve: 'cashier_empty' });
  });
  it('never calls a wallet the desk does not print empty', () => {
    expect(deskAttention(rows, states, locations, NOW, () => false).has('eve')).toBe(false);
  });
  it('a stale page report is not Browsing', () => {
    expect(states.has('fay')).toBe(false);
  });
  it('hands back the same list when no key is pressed', () => {
    expect(filterByLiveBy(rows, deskRowId, null, states, flags)).toBe(rows);
    expect(
      filterByLiveBy(rows, deskRowId, 'attention', states, flags).map((row) => row.userId)
    ).toEqual(['bob', 'eve']);
  });
  it('says nothing when the desk holds no live answer', () => {
    const none = deskLiveStates(rows, new Map(), new Map());
    expect(none.size).toBe(0);
    expect(deskAttention(rows, none, new Map(), NOW, () => true).size).toBe(0);
  });
});

describe('the desk prints the shared components', () => {
  it('imports the same three components Player Management prints', () => {
    const names =
      /import \{\s*PlayerAttentionTags,\s*PlayerCashRollup,\s*PlayerLiveKeys,[\s\S]{0,80}?\} from '\.\.\/components\/club\/PlayerLiveExtras';/;
    expect(desk).toMatch(names);
    expect(roster).toMatch(names);
    for (const page of [desk, roster]) {
      expect(page).not.toContain('className="member-rollup"');
      expect(page).not.toContain('className="member-flags"');
      expect(page).not.toContain('members-live-keys');
    }
  });
  it('presses no key by default and forgets a pressed key when the club changes', () => {
    expect(desk).toContain('useState<LiveFilter | null>(null)');
    expect(desk).toMatch(
      /useEffect\(\(\) => \{\s*setDeskLiveFilter\(null\);\s*\}, \[clubUuid\]\);/
    );
    expect(desk).toContain('const activeLiveFilter = cardClub ? deskLiveFilter : null;');
  });
  it('narrows the list the hidden-selection guard reads', () => {
    expect(desk).toMatch(
      /const list = useMemo\(\s*\(\) => filterByLiveBy\(rosterList, deskRowId, activeLiveFilter, deskStates, deskFlags\)/
    );
    expect(desk).toContain(
      'const visibleRosterIds = useMemo(() => new Set(list.map((row) => row.userId)), [list]);'
    );
  });
  it('stacks the tags and the roll-up above the strip, in the strip row', () => {
    expect(desk).toMatch(
      /<span className="member-live-stack">\s*<PlayerAttentionTags flags=\{flags\} \/>\s*\{rollup && <PlayerCashRollup rollup=\{rollup\} \/>\}\s*\{liveStrip\}\s*<\/span>/
    );
    expect(sheet).toMatch(
      /& :global\(\.member-live-stack\) \{\s*grid-area: 2\/1\/3\/-1;\s*display: grid;\s*min-width: 0;/
    );
  });
  it('keeps every name the live cashier check reads', () => {
    for (const kept of [
      'Search ${', // the search box is named "Search N Members"
      "'No Members Match That Search.'",
      'aria-label={`Include ${r.name}`}',
      'aria-label={`Manage ${r.name}`}',
      'data-player-cards="cashier"',
      'data-cashier-surface="trade"',
    ])
      expect(desk).toContain(kept);
  });
});
