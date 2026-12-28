/**
 * TOURNAMENT RULE LABELS STAY ON ONE LINE, NEVER STACKED.
 *
 * Dan, 2026-12-28, on the before and after picture of the row, verbatim:
 * "YES THATS HOW IT SHOULD BE, ONE LINE, NEVER STACKED".
 *
 * The pills on the tournament details page wrapped onto three lines on a phone.
 * When a row is too long the type gets smaller, then the longest words get
 * shorter. It never wraps, scrolls sideways or cuts a label off. The browser
 * case in tests/e2e/css/tournamentLobbyTabPanelHeightCases.ts measures it.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import OneLineLabels from '../src/components/common/OneLineLabels';
import { fitLabels, MIN_LABEL_PX, shorterForms } from '../src/components/common/fitLabels';

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');
afterEach(cleanup);

// Arial bold capitals, wider than the app's own condensed font.
const wide = (text: string) => text.length * 0.68;
const pill = { maxPx: 18, padEm: 0.2, edgePx: 2 };
const SUNDAY = [
  'Rebuy',
  'Add-On',
  'XMTT',
  'BB Ante',
  'Bubble Protection',
  'Final Table Deal',
  'No Chat',
];

describe('one line, never stacked', () => {
  it('both places that list the rules use the one row that cannot wrap', () => {
    const details = read('src/components/tournament/details/DetailOverviewTab.tsx');
    const card = read('src/components/tournament/TournamentLobbyCard.tsx');
    for (const source of [details, card]) {
      expect(source).toMatch(/<OneLineLabels[^>]*ariaLabel="Tournament Rules"/s);
      expect(
        source.match(/ariaLabel="Tournament Rules"|aria-label="Tournament Rules"/g)
      ).toHaveLength(1);
    }
  });

  it('nothing in the styles wraps, scrolls or cuts the row', () => {
    const own = read('src/components/common/OneLineLabels.css').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(own).toContain('flex-wrap: nowrap');
    expect(own).toContain('white-space: nowrap');
    expect(own).not.toMatch(/overflow|ellipsis|flex-wrap:\s*wrap|white-space:\s*normal/);
    const rules = (file: string, name: string) =>
      [...read(file).matchAll(new RegExp(`\\${name}\\b[^{]*\\{([^}]*)\\}`, 'g'))]
        .map((m) => m[1])
        .join('\n');
    const places =
      rules('src/components/tournament/details/DetailOverviewTab.css', '.dov-tags') +
      rules('src/components/tournament/TournamentLobbyCard.module.css', '.tags') +
      rules('src/components/tournament/TournamentLobbyCard.module.css', '.badges');
    expect(places).not.toMatch(/overflow|ellipsis|flex-wrap:\s*wrap|white-space:\s*normal/);
  });

  it('gives way by smaller type first, then by shorter words, longest first', () => {
    const roomy = fitLabels(SUNDAY, 590, wide, pill);
    expect(roomy.texts).toEqual(SUNDAY);
    const phone = fitLabels(SUNDAY, 365, wide, pill);
    expect(phone.px).toBeGreaterThanOrEqual(MIN_LABEL_PX);
    expect(phone.texts).toContain('Rebuy');
    expect(phone.texts).toContain('Bubble');
    expect(phone.texts).toContain('FT Deal');
    for (const [labels, width] of [
      [SUNDAY, 310],
      [[...SUNDAY, 'You Are In', 'Mystery Bounty', 'Multi-Day', 'VIP Only', 'Accelerated'], 310],
    ] as const) {
      const { texts, px } = fitLabels(labels, width, wide, pill);
      const drawn = texts.reduce((sum, t) => sum + (wide(t) + pill.padEm) * px + pill.edgePx, 0);
      expect(texts).toHaveLength(labels.length);
      expect(drawn + (labels.length - 1) * 0.25 * px).toBeLessThanOrEqual(width);
    }
  });

  it('every label the details page can show has a form of at most four letters', () => {
    const source = read('src/components/tournament/details/DetailOverviewTab.tsx');
    const from = source.indexOf('const tags = useMemo(');
    const block = source.slice(from, source.indexOf('return out;', from));
    const labels = [...block.matchAll(/label: '([^']+)'/g)].map((m) => m[1]);
    expect(labels.length).toBeGreaterThanOrEqual(16);
    for (const label of [...labels, 'Early Bird +2K'])
      expect(shorterForms(label).at(-1)!.length, label).toBeLessThanOrEqual(4);
  });

  it('draws every label, in order, as a named group', () => {
    render(
      <OneLineLabels ariaLabel="Tournament Rules" labels={SUNDAY.map((text) => ({ text }))} pill />
    );
    const row = screen.getByRole('group', { name: 'Tournament Rules' });
    expect([...row.children].map((child) => child.textContent)).toEqual(SUNDAY);
  });
});
