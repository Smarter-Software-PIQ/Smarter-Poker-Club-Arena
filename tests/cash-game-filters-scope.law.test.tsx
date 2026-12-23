/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CASH GAME FILTERS SCOPE — HARDENING LAW (Dan 2026-12-21)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Owner ruling (2026-12-21):
 *   1. Cash Game Lobby -> "All Games" -> Filters MUST show ALL cash filter
 *      options (Game Type / Games across Hold'em, Omaha & Limit, Game Style,
 *      Blinds/Stakes, Table Size, Required/Exclude Features, Sort, Cash
 *      Visibility) and actually filter the All Games cash board.
 *   2. Cash Game Lobby -> "NLH" -> Filters MUST ONLY show NLH / Hold'em
 *      filters — NEVER Omaha/PLO or Limit switcher tabs or chips.
 *   3. Cash Game Lobby -> "PLO" -> Filters MUST ONLY show PLO / Omaha
 *      filters — NEVER NLH/Hold'em or Limit switcher tabs or chips.
 *   4. Cash Game Lobby -> "Limit" -> Filters MUST ONLY show Limit filters.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import AdvancedFilters, {
  loadFilters,
  sanitizeStore,
  saveFilters,
} from '../src/components/lobby/AdvancedFilters';
import {
  emptyFilterValue,
  FILTER_SPECS,
  isFilterActive,
  rowPassesFilter,
  type FilterableRow,
} from '../src/components/lobby/advancedFilterSpec';
import { cashVariantVisible } from '../src/components/lobby/cashBoardVisibility';
import { isFixedLimitVariant } from '../src/lib/bettingStructure';

vi.mock('../src/lib/authUtils', () => ({
  readLocalSession: () => null,
}));
vi.mock('../src/hooks/usePlatformCapability', () => ({
  usePlatformCapability: () => 'available',
}));

const CLUB_ID = 'cash-filters-scope-law-club';
const SORT_OPTIONS = [
  { key: 'recommended', label: 'Recommended' },
  { key: 'stakes_high', label: 'Stakes: High To Low' },
  { key: 'stakes_low', label: 'Stakes: Low To High' },
  { key: 'players', label: 'Most Players' },
];

const cashRow = (overrides: Partial<FilterableRow> = {}): FilterableRow => ({
  variant: 'nlh',
  price: 2,
  seats: 6,
  seatsTaken: 3,
  style: 'classic',
  name: 'NLH 1/2',
  row: { bomb_pot_enabled: false, straddle_enabled: false, ante_enabled: false, ante: 0 },
  settings: {},
  ...overrides,
});

beforeEach(() => {
  localStorage.clear();
});

describe('cash game filters scope hardening', () => {
  it('All Games cash filters expose every cash game type, stakes/blinds, style, table size and features without a game-type switcher bar', () => {
    const applied = vi.fn();
    render(
      <AdvancedFilters
        clubId={CLUB_ID}
        initialType="ALL"
        allowedTypes={['ALL']}
        sortOnly={false}
        sortKey="recommended"
        sortOptions={SORT_OPTIONS}
        onSortChange={vi.fn()}
        cashVisibility={{
          showEmptyTables: false,
          onToggleShowEmptyTables: vi.fn(),
          includeFixedLimit: false,
          onToggleIncludeFixedLimit: vi.fn(),
        }}
        onClose={vi.fn()}
        onApply={applied}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Game Filters' });
    expect(within(dialog).getByText('Cash Games')).toBeInTheDocument();
    expect(within(dialog).getByText(/All Games · 0 Active Filters/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Game Type' })).toBeNull();

    // All cash game types present under Games
    for (const label of [
      'NLH',
      'Crazy Pineapple',
      '6+',
      'PLO 4c',
      'PLO 5c',
      'PLO 6c',
      'PLO Hi/Lo',
      'Fixed Limit Holdem',
    ]) {
      expect(within(dialog).getByRole('button', { name: label, exact: true })).toBeInTheDocument();
    }

    // Stakes / Blinds, Game Style, Table Size, Required & Exclude Features all present
    expect(within(dialog).getByRole('heading', { name: /^Blinds ·/ })).toBeInTheDocument();
    for (const stake of ['Micro', 'Small', 'Mid', 'High']) {
      expect(within(dialog).getByRole('button', { name: stake, exact: true })).toBeInTheDocument();
    }
    expect(within(dialog).getByRole('heading', { name: 'Game Style' })).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: /^Table Size ·/ })).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: 'Required Features' })).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: 'Exclude Features' })).toBeInTheDocument();

    // Selecting filters persists under ALL and survives sanitizeStore / loadFilters
    fireEvent.click(within(dialog).getByRole('button', { name: 'NLH', exact: true }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'PLO 4c', exact: true }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Micro', exact: true }));

    const saved = loadFilters(CLUB_ID);
    expect(saved.ALL?.games).toEqual(['nlh', 'plo4']);
    expect(saved.ALL?.selectedRanges).toEqual(['micro']);
    expect(sanitizeStore(saved).ALL).toEqual(saved.ALL);
    expect(applied).toHaveBeenCalled();

    // Reset All Games clears ALL only without disturbing HOLDEM/OMAHA
    const holdemChoice = { ...emptyFilterValue(FILTER_SPECS.HOLDEM), games: ['nlh'] };
    saveFilters(CLUB_ID, { ...saved, HOLDEM: holdemChoice });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset All Games' }));
    expect(loadFilters(CLUB_ID).ALL).toEqual(emptyFilterValue(FILTER_SPECS.ALL));
  });

  it('All Games cash filter spec filters mixed cash tables by variant, stakes and explicit fixed-limit selection', () => {
    const spec = FILTER_SPECS.ALL;
    expect(spec.statuses.map((s) => s.key)).not.toContain('empty');

    const nlhSmall = cashRow({ variant: 'nlh', price: 2 });
    const plo4Micro = cashRow({ variant: 'plo4', price: 0.1 });
    const plo5High = cashRow({ variant: 'plo5', price: 20 });
    const flhMid = cashRow({ variant: 'flh', price: 5 });

    const onlyNlhAndPlo4 = { ...emptyFilterValue(spec), games: ['nlh', 'plo4'] };
    expect(isFilterActive(spec, onlyNlhAndPlo4)).toBe(true);
    expect(rowPassesFilter(spec, onlyNlhAndPlo4, nlhSmall)).toBe(true);
    expect(rowPassesFilter(spec, onlyNlhAndPlo4, plo4Micro)).toBe(true);
    expect(rowPassesFilter(spec, onlyNlhAndPlo4, plo5High)).toBe(false);
    expect(rowPassesFilter(spec, onlyNlhAndPlo4, flhMid)).toBe(false);

    const microOnly = { ...emptyFilterValue(spec), selectedRanges: ['micro'] };
    expect(rowPassesFilter(spec, microOnly, plo4Micro)).toBe(true);
    expect(rowPassesFilter(spec, microOnly, nlhSmall)).toBe(false);
    expect(rowPassesFilter(spec, microOnly, plo5High)).toBe(false);

    const flhOnly = { ...emptyFilterValue(spec), games: ['flh'] };
    const explicitFixedLimit = flhOnly.games.some((key) => isFixedLimitVariant(key));
    expect(explicitFixedLimit).toBe(true);
    expect(cashVariantVisible('flh', 'ALL', explicitFixedLimit)).toBe(true);
    expect(rowPassesFilter(spec, flhOnly, flhMid)).toBe(true);
    expect(rowPassesFilter(spec, flhOnly, nlhSmall)).toBe(false);
  });

  it('NLH cash filters show ONLY Holdem options and NEVER Omaha/PLO or Limit tabs or chips', () => {
    render(
      <AdvancedFilters
        clubId={CLUB_ID}
        initialType="HOLDEM"
        allowedTypes={['HOLDEM']}
        sortOnly={false}
        sortKey="recommended"
        sortOptions={SORT_OPTIONS}
        onSortChange={vi.fn()}
        onClose={vi.fn()}
        onApply={vi.fn()}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Game Filters' });
    expect(within(dialog).getByText('Cash Games')).toBeInTheDocument();
    expect(within(dialog).getByText(/Hold'em · 0 Active Filters/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Game Type' })).toBeNull();

    // Hold'em chips are present
    for (const label of ['NLH', 'Crazy Pineapple', '6+']) {
      expect(within(dialog).getByRole('button', { name: label, exact: true })).toBeInTheDocument();
    }

    // Omaha/PLO and Limit controls must NEVER appear on NLH filters
    for (const forbidden of [
      'Omaha',
      'Limit',
      'PLO 4c',
      'PLO 5c',
      'PLO 6c',
      'PLO Hi/Lo',
      'Fixed Limit Holdem',
    ]) {
      expect(within(dialog).queryByRole('button', { name: forbidden, exact: true })).toBeNull();
    }
  });

  it('PLO cash filters show ONLY Omaha options and NEVER NLH/Holdem or Limit tabs or chips', () => {
    render(
      <AdvancedFilters
        clubId={CLUB_ID}
        initialType="OMAHA"
        allowedTypes={['OMAHA']}
        sortOnly={false}
        sortKey="recommended"
        sortOptions={SORT_OPTIONS}
        onSortChange={vi.fn()}
        onClose={vi.fn()}
        onApply={vi.fn()}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Game Filters' });
    expect(within(dialog).getByText('Cash Games')).toBeInTheDocument();
    expect(within(dialog).getByText(/Omaha · 0 Active Filters/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Game Type' })).toBeNull();

    // Omaha/PLO chips are present
    for (const label of ['PLO 4c', 'PLO 5c', 'PLO 6c', 'PLO Hi/Lo']) {
      expect(within(dialog).getByRole('button', { name: label, exact: true })).toBeInTheDocument();
    }

    // Hold'em/NLH and Limit controls must NEVER appear on PLO filters
    for (const forbidden of [
      "Hold'em",
      'Limit',
      'NLH',
      'Crazy Pineapple',
      '6+',
      'Seven-Deuce',
      'Fixed Limit Holdem',
    ]) {
      expect(within(dialog).queryByRole('button', { name: forbidden, exact: true })).toBeNull();
    }
  });

  it('Limit cash filters show ONLY Limit options and NEVER NLH or PLO switcher tabs or chips', () => {
    render(
      <AdvancedFilters
        clubId={CLUB_ID}
        initialType="LIMIT"
        allowedTypes={['LIMIT']}
        sortOnly={false}
        sortKey="recommended"
        sortOptions={SORT_OPTIONS}
        onSortChange={vi.fn()}
        onClose={vi.fn()}
        onApply={vi.fn()}
      />
    );

    const dialog = screen.getByRole('dialog', { name: 'Game Filters' });
    expect(within(dialog).getByText('Cash Games')).toBeInTheDocument();
    expect(within(dialog).getByText(/Limit · 0 Active Filters/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('group', { name: 'Game Type' })).toBeNull();
    expect(
      within(dialog).getByRole('button', { name: 'Fixed Limit Holdem', exact: true })
    ).toBeInTheDocument();

    for (const forbidden of ["Hold'em", 'Omaha', 'NLH', 'PLO 4c', 'PLO 5c', 'PLO 6c']) {
      expect(within(dialog).queryByRole('button', { name: forbidden, exact: true })).toBeNull();
    }
  });

  it('ClubHomePage wires cash AdvancedFilters strictly to [gameType] and never sortOnly on cash ALL', () => {
    const page = readFileSync(path.resolve(__dirname, '..', 'src/pages/ClubHomePage.tsx'), 'utf8');
    expect(page).toContain("sortOnly={gameType === 'ALL' && !showsCash}");
    expect(page).not.toContain("sortOnly={gameType === 'ALL'}");
    expect(page).toContain(
      "gameSection === 'cash'\n                  ? ([gameType] as FilterGameType[])"
    );
    expect(page).toContain('const explicitFixedLimit =');
  });
});
