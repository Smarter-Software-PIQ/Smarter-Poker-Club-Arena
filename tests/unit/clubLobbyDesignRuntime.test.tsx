import { cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClubIdentityCard } from '../../src/components/club-buttons/ClubIdentityCard';
import { ClubLobbyDesignProvider } from '../../src/components/lobby/ClubLobbyDesignProvider';
import { useLobbyBoardDesign } from '../../src/components/lobby/useLobbyDesign';
import {
  CASH_ART,
  CASH_GAMES,
  HEADER_ART,
  cashDesignAttributes,
} from '../../src/components/lobby/clubLobbyCatalog';
import LobbyTable from '../../src/components/lobby/LobbyTable';
import { cashEntry, type LobbyTableRow } from '../../src/components/lobby/lobbyEntries';

vi.mock('../../src/services/tableWarmup', () => ({
  warmTable: vi.fn(),
  observeLobbyTableWarmups: () => () => {},
}));
vi.mock('../../src/hooks/useSpinTierAvailability', () => ({ useSpinTierAvailability: () => null }));

afterEach(cleanup);

function game(id: string, game_variant: string, template = 'classic') {
  return cashEntry({
    id,
    name: 'One Table',
    game_variant,
    cluster_id: id,
    cluster_template: template,
    small_blind: 1,
    big_blind: 2,
    min_buy_in: 80,
    max_buy_in: 400,
    current_players: 3,
    max_players: 6,
    status: 'open',
  } as LobbyTableRow);
}

const design = {
  header: { layout: 'compact', art: 'membership-skyline' },
  cash: { layout: 'centered', art: 'sit-green' },
  games: {
    'lightning-plo4': { art: 'library-020' },
    plo4: { layout: 'compact' },
    plo8: { art: 'auto' },
  },
};

describe('club lobby appearance', () => {
  it('maps valid games and artwork without accepting arbitrary image URLs', () => {
    for (const list of [CASH_ART, CASH_GAMES, HEADER_ART]) {
      expect(new Set(list.map((item) => item.id)).size).toBe(list.length);
    }
    for (const image of [...HEADER_ART, ...CASH_ART.filter((item) => item.id !== 'auto')]) {
      expect(image.src).toBeTruthy();
    }
    const attrs = cashDesignAttributes(
      { ...design, games: { nlh: { art: 'https://invalid.example/test' } } },
      'nlh'
    );
    expect(attrs['data-board-scene']).toBe('sit-green');
    expect(JSON.stringify(attrs)).not.toContain('invalid.example');
  });

  it('uses the same club settings in mobile and desktop, retaining live behavior and resetting on club change', () => {
    const onShare = vi.fn();
    const onSelect = vi.fn();
    const entries = [
      game('classic', 'plo4'),
      game('fast', 'plo4', 'action'),
      game('excluded', 'plo8', 'madness'),
      game('fallback', 'plo5'),
    ];
    const board = (settings: unknown) => (
      <MemoryRouter>
        <ClubLobbyDesignProvider settings={settings}>
          <ClubIdentityCard
            clubName="Club"
            clubId="42"
            pokerAlias="Member"
            wallet={<span>Wallet</span>}
            onShare={onShare}
          />
          <LobbyTable
            category="OMAHA"
            entries={entries}
            selectedId={null}
            onSelect={onSelect}
            onActivate={vi.fn()}
            ctx={{
              waitlistedIds: new Set(),
              seatedIds: new Set(),
              registeredIds: new Set(),
              favoriteIds: new Set(),
            }}
          />
        </ClubLobbyDesignProvider>
      </MemoryRouter>
    );
    const { container, rerender } = render(board({ lobby_design: design }));
    const header = () => container.querySelector('.club-membership')!;
    const rows = (id: string) =>
      Array.from(container.querySelectorAll<HTMLElement>(`[data-game-heading="${id}"]`));
    expect(header()).toHaveAttribute('data-header-layout', 'compact');
    expect(header()).toHaveAttribute('data-header-art', 'membership-skyline');
    fireEvent.click(header().querySelector('.club-membership__share')!);
    expect(onShare).toHaveBeenCalledOnce();
    for (const [id, layout, art] of [
      ['classic', 'compact', 'sit-green'],
      ['fast', 'centered', 'library-020'],
      ['excluded', 'centered', 'vegas-suite'],
      ['fallback', 'centered', 'sit-green'],
    ]) {
      expect(rows(id)).toHaveLength(2);
      for (const row of rows(id)) {
        expect(row).toHaveAttribute('data-cash-layout', layout);
        expect(row).toHaveAttribute('data-board-scene', art);
        expect(row.style.getPropertyValue('--panorama')).toContain(art);
      }
    }
    fireEvent.click(rows('fast')[0]);
    expect(onSelect).toHaveBeenCalledWith(entries[1]);
    rerender(board({}));
    expect(header()).toHaveAttribute('data-header-art', 'membership');
    expect(header()).toHaveAttribute('data-header-layout', 'signature');
    expect(rows('fast')[0]).toHaveAttribute('data-board-scene', 'vegas-fountains');
    expect(rows('classic')[0]).toHaveAttribute('data-cash-layout', 'panorama');
  });

  it('leaves noncash board art alone, including inside the editor preview', () => {
    const { result } = renderHook(
      () => useLobbyBoardDesign({ ...game('t', 'nlh'), kind: 'spin' }, 'spin-nlh'),
      {
        wrapper: ({ children }) => (
          <ClubLobbyDesignProvider design={design}>{children}</ClubLobbyDesignProvider>
        ),
      }
    );
    expect(result.current).toEqual({ 'data-board-scene': 'spin-nlh' });
  });
});
