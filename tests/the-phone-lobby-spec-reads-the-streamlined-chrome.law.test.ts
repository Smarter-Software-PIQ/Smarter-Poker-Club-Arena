import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { headingForOrder, orderForHeading } from '../src/components/lobby/lobbySortBridge';
import {
  PRODUCTION_LACKS_FIXTURE,
  SELECTOR_MISSED_FIXTURE,
  FIXTURE_ABSENCE_UNPROVEN,
  liveCashGameIds,
  missingFixtureError,
  proveCashGameCountAbsence,
  SPECTATOR_GAME_CAP,
  SPECTATOR_GAME_FLOOR,
  spectatorGameTarget,
} from './e2e/support/productionFixture';
import { readdirSync } from 'node:fs';

/**
 * THE PHONE LOBBY SPEC READS THE STREAMLINED CHROME (Post-Deploy E2E
 * 47247083652, 2026-12-04).
 *
 * The approved Streamlined Chrome lobby (#12582) put a visible Sort line above
 * the game list and, on a phone, visually hid the table's column strip it
 * replaces. tests/e2e/production-mobile-lobby-chrome.spec.ts still centred the
 * Players counts under that hidden strip and clicked its Players heading, so
 * two tests failed in both engines (one after a 300 s click retry). A third
 * demanded four live cash games and went red whenever the floor ran three.
 *
 * Each decision is pinned here, without a browser:
 *   - the strip is hidden on a phone by the approved stylesheet, and the Sort
 *     line's Most Players is the Players heading sort the spec persists;
 *   - the spec measures the Players column against its own cells and sorts
 *     from the Sort line, never from the hidden heading;
 *   - fewer than four live cash games is a proved PRODUCTION_LACKS_FIXTURE
 *     non-verdict, and a lobby that shows fewer than the catalogue holds stays
 *     red as a selector miss.
 *
 * 2026-12-17: production runs low volume on purpose, so "fewer than four" was
 * the normal state and the proof certified nothing for days (Post-Deploy E2E
 * 50009929325, 50031564626). It now opens every live cash game the catalogue
 * reports, up to the four-page cap and never fewer than two, and only fewer
 * than two is a non-verdict. No production spec may demand a fixed count of
 * live cash games above that floor again.
 */

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const SPEC = read('tests/e2e/production-mobile-lobby-chrome.spec.ts');

describe('the approved phone lobby', () => {
  it('hides the column strip on a phone and offers Most Players on the Sort line', () => {
    const css = read('src/components/lobby/LobbyStreamlinedChrome.css');
    expect(css).toMatch(
      /@media \(max-width: 900px\)\s*\{[^}]*\.compact-lobby\s+thead\s*\{[^}]*clip-path:\s*inset\(50%\)/
    );
    const page = read('src/pages/ClubHomePage.tsx');
    expect(page).toContain('ariaLabel="Sort Games"');
    expect(page).toContain('triggerClassName="lobby-sortline__trigger"');
    expect(page).toMatch(/\{ key: 'players', label: 'Most Players' \}/);
    // Most Players IS the Players heading sort, so the account key the spec
    // reads back (lobby:headingSort:HOLDEM) is written by the Sort line too.
    expect(headingForOrder('HOLDEM', 'players')).toEqual({ key: 'players', dir: 'desc' });
    expect(orderForHeading('HOLDEM', 'players', 'desc')).toBe('players');
  });
});

describe('production-mobile-lobby-chrome.spec.ts follows it', () => {
  it('measures the Players column against its own cells, not the hidden strip', () => {
    expect(SPEC).not.toContain("querySelector('thead th:nth-child(3)')");
    expect(SPEC).toContain("closest('td')");
    expect(SPEC).toContain('expect(rowLayout.stripHidden).toBe(true);');
  });

  it('sorts by Players from the Sort line, never by clicking the hidden heading', () => {
    expect(SPEC).not.toMatch(
      /columnheader', \{ name: \/\^Players\/ \}\)\s*\.filter\(\{ visible: true \}\)/
    );
    expect(SPEC).toContain("getByRole('group', { name: 'Sort Games Options', exact: true })");
    expect(SPEC).toContain("getByRole('button', { name: 'Most Players', exact: true })");
  });

  it('opens what the catalogue holds and classifies fewer than two honestly', () => {
    expect(SPEC).toContain('const target = spectatorGameTarget(catalogueRows);');
    expect(SPEC).toContain('proveCashGameCountAbsence(target, shown, catalogueRows)');
    expect(SPEC).toContain('.toHaveCount(target + 1);');
    expect(SPEC).not.toMatch(/proveCashGameCountAbsence\(4,/);
    expect(SPEC).not.toMatch(
      /expect\.poll\(\(\) => cards\.count\(\)\)\.toBeGreaterThanOrEqual\(4\);/
    );
  });
});

describe('spectatorGameTarget', () => {
  const row = (id: string, players: number) => ({
    id,
    cluster_id: null,
    current_players: players,
    status: 'active',
    club_id: 'club',
  });
  const live = (n: number) => Array.from({ length: n }, (_, i) => row(`t${i}`, 2));

  it('opens every live game up to the page cap, never fewer than the floor', () => {
    expect(SPECTATOR_GAME_CAP).toBe(4);
    expect(SPECTATOR_GAME_FLOOR).toBe(2);
    expect(spectatorGameTarget(live(0))).toBe(2);
    expect(spectatorGameTarget(live(1))).toBe(2);
    expect(spectatorGameTarget(live(2))).toBe(2);
    expect(spectatorGameTarget(live(3))).toBe(3);
    expect(spectatorGameTarget(live(4))).toBe(4);
    expect(spectatorGameTarget(live(9))).toBe(4);
  });

  it('keeps the cap when the catalogue was not read, so an unread catalogue stays red', () => {
    expect(spectatorGameTarget(null)).toBe(4);
    const unread = missingFixtureError(
      proveCashGameCountAbsence(spectatorGameTarget(null), [], null)
    );
    expect(unread.message.startsWith(FIXTURE_ABSENCE_UNPROVEN)).toBe(true);
  });

  it('the cap is the client page cap', () => {
    expect(read('src/pages/MultiTablePage.tsx')).toContain(
      `const MAX_TABLES = ${SPECTATOR_GAME_CAP};`
    );
  });

  it('a two-game floor is a non-verdict only below two, and a miss at two stays red', () => {
    const one = [row('a', 2)];
    expect(
      missingFixtureError(proveCashGameCountAbsence(spectatorGameTarget(one), [], one)).message
    ).toMatch(/^PRODUCTION_LACKS_FIXTURE cash\/2\+live-games\/running:/);
    const two = [row('a', 2), row('b', 3)];
    expect(
      missingFixtureError(proveCashGameCountAbsence(spectatorGameTarget(two), ['a'], two)).message
    ).toMatch(new RegExp(`^${SELECTOR_MISSED_FIXTURE}`));
  });
});

describe('no production spec demands a fixed live cash game count above the floor', () => {
  it('every proveCashGameCountAbsence call in a production spec takes a derived target', () => {
    const e2e = join(ROOT, 'tests', 'e2e');
    const specs = readdirSync(e2e).filter((name) => /^production-.*\.spec\.ts$/.test(name));
    expect(specs.length).toBeGreaterThan(0);
    for (const name of specs) {
      const source = read(`tests/e2e/${name}`);
      for (const match of source.matchAll(/proveCashGameCountAbsence\(\s*(\d+)\s*,/g)) {
        expect(
          Number(match[1]),
          `${name} demands ${match[1]} live cash games; derive the count with spectatorGameTarget`
        ).toBeLessThanOrEqual(SPECTATOR_GAME_FLOOR);
      }
    }
  });
});

describe('proveCashGameCountAbsence', () => {
  const row = (id: string, players: number, cluster: string | null = null, status = 'active') => ({
    id,
    cluster_id: cluster,
    current_players: players,
    status,
    club_id: 'club',
  });

  it('counts one game per cluster and per standalone table, live only', () => {
    expect(
      liveCashGameIds([
        row('a', 3, 'g1'),
        row('b', 2, 'g1'),
        row('c', 0, 'g2'),
        row('d', 4),
        row('e', 5, null, 'closed'),
        row('f', 0),
      ]).sort()
    ).toEqual(['d', 'g1']);
  });

  it('is a non-verdict only when the catalogue also lacks the games', () => {
    const three = [row('a', 2, 'g1'), row('b', 2, 'g2'), row('c', 2)];
    const absent = missingFixtureError(proveCashGameCountAbsence(4, ['a', 'b', 'c'], three));
    expect(
      absent.message.startsWith(`${PRODUCTION_LACKS_FIXTURE} cash/4+live-games/running:`)
    ).toBe(true);

    const five = [...three, row('d', 2, 'g3'), row('e', 6)];
    const missed = missingFixtureError(proveCashGameCountAbsence(4, ['a', 'b', 'c'], five));
    expect(missed.message.startsWith(SELECTOR_MISSED_FIXTURE)).toBe(true);

    const unread = missingFixtureError(proveCashGameCountAbsence(4, [], null));
    expect(unread.message.startsWith(FIXTURE_ABSENCE_UNPROVEN)).toBe(true);
  });

  it('scrolls a game heading into view before it asserts the heading is on screen (alert 371597)', () => {
    const scrolled = SPEC.indexOf('await heading.scrollIntoViewIfNeeded()');
    expect(scrolled).toBeGreaterThan(SPEC.indexOf('await sampleRow.scrollIntoViewIfNeeded()'));
    expect(scrolled).toBeLessThan(SPEC.indexOf('await expect(heading).toBeInViewport()'));
  });
});
