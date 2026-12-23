import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { SPIN_GAME_TYPES } from '../../src/config/spinSpec';
import { EventShowcase } from '../../src/components/lobby/EventShowcase';
import LobbyTable from '../../src/components/lobby/LobbyTable';
import { tournamentEntry, type LobbyTournamentRow } from '../../src/components/lobby/lobbyEntries';
import { getDefaultPokerAvatarUrl } from '../../src/utils/avatarGenerator';

vi.mock('../../src/services/tableWarmup', () => ({
  warmTable: vi.fn(),
  observeLobbyTableWarmups: () => () => {},
}));
vi.mock('../../src/hooks/useSpinTierAvailability', () => ({ useSpinTierAvailability: () => null }));
vi.mock('../../src/services/AvatarService', () => ({
  avatarService: {
    getUserAvatars: async () => new Map([['player', '/avatars/table/free_fox@2x.webp']]),
  },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select() {
        return this;
      },
      eq() {
        return this;
      },
      limit() {
        return this;
      },
      abortSignal: async () => ({ data: [{ user_id: 'player' }], error: null }),
    }),
  },
}));
afterEach(cleanup);

const entries = SPIN_GAME_TYPES.map((game_type) =>
  tournamentEntry(
    {
      id: game_type,
      name: '50 Chip Deep Stack Spin ' + game_type,
      game_type,
      variant: 'spin',
      format_contract: 'spin-v1',
      status: 'REGISTERING',
      buy_in_amount: 50,
      current_players: 1,
      max_players: 3,
      starting_chips: 1000,
    } as LobbyTournamentRow,
    'spin'
  )
);

it('keeps one distinct scene per game on the Spins board and in registration', async () => {
  const { container } = render(
    <MemoryRouter>
      <LobbyTable
        category="SPIN"
        entries={entries}
        selectedId={null}
        onSelect={vi.fn()}
        onActivate={vi.fn()}
        ctx={{
          waitlistedIds: new Set(),
          seatedIds: new Set(),
          registeredIds: new Set(),
          favoriteIds: new Set(),
        }}
      />
      {entries.map((entry) => (
        <EventShowcase
          key={entry.id}
          entry={entry}
          data={
            { topPrize: 'Top Prize 5,000', buyIn: '50', registered: '1/3' } as React.ComponentProps<
              typeof EventShowcase
            >['data']
          }
          actions={
            { primaryLabel: 'Join Spin', onPrimary: vi.fn() } as React.ComponentProps<
              typeof EventShowcase
            >['actions']
          }
          satellite={false}
          tickets={0}
          pool={50}
          starts="When Full"
          stack={1000}
          blinds="10/20"
          invite={null}
        />
      ))}
    </MemoryRouter>
  );
  const cards = container.querySelectorAll('.es');
  expect(cards).toHaveLength(entries.length);
  for (const [i, entry] of entries.entries()) {
    const scene = 'spin-' + entry.id.toLowerCase();
    expect(container.querySelector(`[data-game-heading="${entry.id}"]`)).toHaveAttribute(
      'data-board-scene',
      scene
    );
    expect(cards[i].querySelector('.es-banner')).toHaveAttribute('data-board-scene', scene);
    expect(cards[i].querySelector('h2')).toHaveAccessibleName('Poker Spins');
  }
  const seats = cards[0].querySelector('.es-people')!;
  const image = seats.querySelector('img')!;
  await waitFor(() => expect(image).toHaveAttribute('src', '/avatars/table/free_fox@2x.webp'));
  expect(seats.querySelectorAll('span > *')).toHaveLength(1);
  expect(seats.querySelector('svg')).toBeNull();
  expect(seats.querySelector('b')).toHaveTextContent('+');
  fireEvent.error(image);
  expect(image).toHaveAttribute('src', getDefaultPokerAvatarUrl());
  expect(seats.querySelectorAll('span > *')).toHaveLength(1);
});
