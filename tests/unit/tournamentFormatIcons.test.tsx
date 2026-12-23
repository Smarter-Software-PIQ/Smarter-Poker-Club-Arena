import { cleanup, render, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LobbyTable, { tournamentFormatIcon } from '../../src/components/lobby/LobbyTable';
import {
  tournamentEntry,
  type LobbyEntry,
  type LobbyTournamentRow,
} from '../../src/components/lobby/lobbyEntries';

vi.mock('../../src/services/tableWarmup', () => ({
  warmTable: vi.fn(),
  observeLobbyTableWarmups: () => () => {},
}));
vi.mock('../../src/hooks/useSpinTierAvailability', () => ({ useSpinTierAvailability: () => null }));
afterEach(() => {
  cleanup();
  localStorage.clear();
});
function event(id: string, keys: string[], kind: LobbyEntry['kind'] = 'mtt'): LobbyEntry {
  const entry = tournamentEntry(
    {
      id,
      name: id,
      format_contract: 'mtt-v1',
      game_type: 'NLH',
      status: 'REGISTERING',
      start_time: new Date(Date.now() + 600000).toISOString(),
      buy_in_amount: 10,
      buy_in_fee: 1,
      current_players: 3,
      max_players: 100,
    } as LobbyTournamentRow,
    'mtt'
  );
  return { ...entry, kind, rules: keys.map((key) => ({ key, label: key, tip: key })) };
}
const ctx = {
  waitlistedIds: new Set<string>(),
  seatedIds: new Set<string>(),
  registeredIds: new Set<string>(),
  favoriteIds: new Set<string>(),
};
describe('one tournament identity icon per card', () => {
  it.each([
    [['satellite', 'freeroll', 'pko', 'freezeout'], 'pko'],
    [['freeroll', 'mystery', 'freezeout'], 'mystery'],
    [['pko', 'freezeout'], 'pko'],
    [['mystery', 'freezeout'], 'mystery'],
    [['bounty', 'freezeout'], 'bounty'],
    [['freezeout', 'hyper', 'turbo'], 'freezeout'],
    [['hyper', 'turbo', 'deepstack'], 'hyper'],
    [['turbo', 'deepstack', 'rebuy'], 'turbo'],
    [['deepstack', 'rebuy'], 'deepstack'],
    [['rebuy'], 'rebuy'],
    [['reentry'], 'rebuy'],
    [['addon'], 'rebuy'],
    [[], 'standard'],
  ] as [string[], string][])('uses recorded rules %j with matching priority', (keys, expected) => {
    expect(tournamentFormatIcon(event('Unrelated Event Name', keys))).toBe(expected);
  });
  it('does not infer a type from a title or put tournament icons on cash rows', () => {
    expect(tournamentFormatIcon(event('Satellite Mystery Bounty Freezeout', []))).toBe('standard');
    expect(tournamentFormatIcon(event('Cash', ['bounty'], 'cash'))).toBeNull();
  });
  it.each([0, 200])('keeps the progressive KO badge in the lower panel at buy-in %i', (price) => {
    const entry = tournamentEntry(
      {
        ...event('Sunday Special', []).raw,
        is_pko: true,
        is_bounty: true,
        buy_in_amount: price,
        buy_in_fee: 0,
        is_rebuy: true,
      } as LobbyTournamentRow,
      'mtt'
    );
    render(
      <MemoryRouter>
        <LobbyTable
          entries={[entry]}
          category="MTT"
          selectedId={null}
          onSelect={() => {}}
          onActivate={() => {}}
          ctx={ctx}
        />
      </MemoryRouter>
    );
    const scenes = document.querySelectorAll('tr[data-mtt-artwork] .mtt-scene');
    expect(scenes).toHaveLength(2);
    for (const scene of scenes) {
      const panel = scene.querySelector('.lt-mtt-panel')!;
      expect(panel).toBeInTheDocument();
      expect(panel.querySelector('[data-tournament-icon="pko"] img')).toHaveAttribute(
        'src',
        expect.stringContaining('game-card-icons/progressive-ko-v1.webp')
      );
      expect(
        panel.querySelector('[data-tournament-icon="pko"] .lt-format-caption')
      ).toHaveTextContent(/^Progressive Knockout$/);
      expect(panel.querySelector('.mtt-scene-gtd')).toBeInTheDocument();
      expect(panel.querySelector('.mtt-scene-meta')).toBeInTheDocument();
      expect(panel.querySelector('.mtt-scene-title')).toBeNull();
    }
  });
  it('puts exactly one accessible identity in both headlines for every tournament kind', () => {
    const entries = [
      event('Satellite', ['satellite']),
      event('Free', ['freeroll']),
      event('PKO', ['pko']),
      event('Mystery', ['mystery']),
      event('Freezeout', ['freezeout']),
      event('Hyper', ['hyper']),
      event('Turbo', ['turbo']),
      event('Deep', ['deepstack']),
      event('Rebuy', ['rebuy']),
      event('Rebuy And Add On', ['rebuy', 'addon']),
      event('Add On Only', ['addon']),
      event('Reentry Only', ['reentry']),
      event('Spin', [], 'spin'),
      event('Deep Stack Spin', ['deepstack'], 'spin'),
      event('Turbo Spin', ['turbo'], 'spin'),
      event('PKO Spin', ['pko'], 'spin'),
      event('Mystery Spin', ['mystery'], 'spin'),
      event('SNG', [], 'sng'),
    ];
    render(
      <MemoryRouter>
        <LobbyTable
          entries={entries}
          category="MTT"
          selectedId={null}
          onSelect={() => {}}
          onActivate={() => {}}
          ctx={ctx}
        />
      </MemoryRouter>
    );
    for (const entry of entries) {
      for (const selector of ['.compact-lobby tbody', '.lobby-table-wrap tbody']) {
        const row = document.querySelector(`${selector} tr[data-id="${entry.id}"]`)!;
        const heading = row.previousElementSibling!;
        expect(heading.getAttribute('data-tournament-heading')).toBe(entry.id);
        const icons = heading.querySelectorAll('[data-tournament-icon]');
        expect(icons).toHaveLength(1);
        expect(icons[0].closest('.compact-lobby__title, .lt-name__line1')).not.toBeNull();
        expect(icons[0].getAttribute('data-tournament-icon')).toBe(tournamentFormatIcon(entry));
        if (tournamentFormatIcon(entry) === 'rebuy') {
          expect(icons[0].querySelector('img')?.getAttribute('src')).toContain(
            'rebuy-addon-chip-stack-v1.webp'
          );
        } else if (['PKO', 'Mystery', 'Turbo', 'Free'].includes(entry.name)) {
          const file = {
            PKO: 'game-card-icons/progressive-ko-v1.webp',
            Mystery: 'game-card-icons/mystery-chest-cobalt-v1.webp',
            Turbo: 'game-card-icons/turbo-wordmark-v1.webp',
            Free: 'assets/club-buttons/lobby/chrome-arena-emblems-v2/freeroll-opt-v1.webp',
          }[entry.name]!;
          expect(icons[0].querySelector('img')?.getAttribute('src')).toContain(file);
        } else {
          expect(icons[0].querySelector('svg')).not.toBeNull();
        }
        if (tournamentFormatIcon(entry) === 'hyper') {
          expect(icons[0].hasAttribute('data-lobby-symbol')).toBe(false);
          expect(icons[0].querySelector('[data-lobby-art]')).toBeNull();
        }
        if (entry.kind === 'spin') {
          expect(icons[0].querySelector('.lt-format-badge')).toBeNull();
          expect(icons[0]).toHaveAccessibleName('Spin Tournament');
          expect(icons[0]).toHaveAttribute('title', 'Spin Tournament');
        } else {
          expect(icons[0].getAttribute('aria-label')).toMatch(/Tournament/);
        }
        if (entry.name === 'PKO') expect(icons[0].textContent).toBe('Progressive Knockout');
        if (entry.name === 'Mystery') expect(icons[0].textContent).toBe('Mystery Bounty');
        if (entry.name === 'Free') expect(icons[0].textContent).toBe('Free Buy Event');
        if (entry.name === 'Rebuy And Add On') {
          expect(icons[0].textContent).toBe('Rebuy + Add On');
          expect(icons[0]).toHaveAccessibleName('Rebuy + Add On Tournament');
        }
        if (entry.name === 'Rebuy') expect(icons[0].textContent).toBe('REBUY');
        if (entry.name === 'Add On Only') expect(icons[0].textContent).toBe('ADD ON');
        if (entry.name === 'Reentry Only') expect(icons[0].textContent).toBe('RE-ENTRY');
        expect(within(row as HTMLElement).queryByText('Top Event')).toBeNull();
      }
    }
  });
});
