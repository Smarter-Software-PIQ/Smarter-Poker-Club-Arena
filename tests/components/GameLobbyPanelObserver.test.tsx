import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
vi.mock('../../src/services/TournamentService', () => ({
  tournamentService: { getTournament: vi.fn(async () => null) },
}));
import GameLobbyPanel from '../../src/components/lobby/GameLobbyPanel';
import { tournamentEntry, type LobbyTournamentRow } from '../../src/components/lobby/lobbyEntries';

afterEach(cleanup);

function panel(kind: 'spin' | 'sng', status: string, registered = false) {
  const capacity = kind === 'spin' ? 3 : 2;
  const raw = {
    id: 'test-game',
    format_contract: kind === 'spin' ? 'spin-v1' : 'sng-v1',
    name: 'Observer Test',
    status,
    variant: kind === 'spin' ? 'spin' : 'nlh',
    current_players: capacity,
    max_players: capacity,
    buy_in_amount: 20,
    starting_chips: 1000,
  } as LobbyTournamentRow;
  const entry = tournamentEntry(raw, kind);
  const onSpinJoin = vi.fn();
  const onRegister = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <MemoryRouter>
      <GameLobbyPanel
        entry={entry}
        clubId="club"
        currentUserId="observer"
        waitlisted={false}
        seated={false}
        registered={registered}
        busy={false}
        onClose={onClose}
        onJoinTable={vi.fn()}
        onWaitlistToggle={vi.fn()}
        onRegister={onRegister}
        onUnregister={vi.fn()}
        onSpinJoin={onSpinJoin}
      />
    </MemoryRouter>
  );
  return { raw, onSpinJoin, onRegister, onClose, view };
}

describe.each(['spin', 'sng'] as const)('%s full game observer entry', (kind) => {
  it('offers Watch on a full running game and calls the existing observer route', () => {
    const { raw, onSpinJoin, onRegister } = panel(kind, 'RUNNING');
    const watch = screen.getByRole('button', { name: 'Watch', exact: true });
    expect(watch).not.toBeDisabled();
    fireEvent.click(watch);
    expect(onSpinJoin).toHaveBeenCalledExactlyOnceWith(raw, kind);
    expect(onRegister).not.toHaveBeenCalled();
  });
  it('does not offer a seat in a full game that has not started', () => {
    panel(kind, 'REGISTERING');
    expect(
      screen.getByRole('button', { name: kind === 'spin' ? 'Game Full' : 'Table Full' })
    ).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Watch', exact: true })).toBeNull();
  });
  it('keeps the return action for an existing entrant', () => {
    const { onSpinJoin } = panel(kind, 'RUNNING', true);
    fireEvent.click(
      screen.getByRole('button', { name: kind === 'spin' ? 'Return To Game' : 'Return To Table' })
    );
    expect(onSpinJoin).toHaveBeenCalledOnce();
  });
  it('keeps completed games closed', () => {
    panel(kind, 'COMPLETED');
    expect(screen.getByRole('button', { name: 'Game Over' })).toBeDisabled();
  });
});

it('mounts the game drawer outside the page stacking context and preserves Close', () => {
  const { view, onClose } = panel('spin', 'RUNNING');
  const dialog = screen.getByRole('dialog');
  expect(view.container).not.toContainElement(dialog);
  expect(dialog.parentElement?.parentElement).toBe(document.body);
  fireEvent.click(screen.getByRole('button', { name: 'Close Game Lobby', exact: true }));
  expect(onClose).toHaveBeenCalledOnce();
});

describe.each([
  ['spin-v1', 'spin', 3, 'Join Spin', true],
  ['sng-v1', 'sng', 2, 'Take Seat', true],
  ['sng-v1', 'sng', 6, 'Register', false],
  ['seat-first-satellite-v1', 'sng', 2, 'Take Seat', true],
  ['mtt-v1', 'mtt', 100, 'Register', false],
] as const)('%s %s capacity %i selected game', (contract, kind, capacity, action, seatFirst) => {
  it('shows one priced action and only invokes the correct handler on click', () => {
    const raw = {
      id: 'showcase',
      format_contract: contract,
      name: 'Deep Stack PLO5',
      status: 'REGISTERING',
      tournament_type: kind === 'mtt' ? 'SATELLITE' : kind.toUpperCase(),
      variant: kind === 'spin' ? 'spin' : 'nlh',
      current_players: 0,
      max_players: capacity,
      buy_in_amount: 9.5,
      buy_in_fee: 0.5,
      starting_chips: 1000,
    } as LobbyTournamentRow;
    const onSpinJoin = vi.fn(),
      onRegister = vi.fn();
    render(
      <MemoryRouter>
        <GameLobbyPanel
          entry={tournamentEntry(raw, kind)}
          clubId="club"
          currentUserId="user"
          waitlisted={false}
          seated={false}
          registered={false}
          busy={false}
          onClose={vi.fn()}
          onJoinTable={vi.fn()}
          onWaitlistToggle={vi.fn()}
          onRegister={onRegister}
          onUnregister={vi.fn()}
          onSpinJoin={onSpinJoin}
        />
      </MemoryRouter>
    );
    expect(onSpinJoin).not.toHaveBeenCalled();
    expect(onRegister).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Invite' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Details' })).toBeEnabled();
    if (kind === 'mtt' || contract === 'seat-first-satellite-v1')
      expect(screen.getByRole('note', { name: 'Ticket Destination' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: action + ' • 10 Chips' }));
    expect(onSpinJoin).toHaveBeenCalledTimes(seatFirst ? 1 : 0);
    expect(onRegister).toHaveBeenCalledTimes(seatFirst ? 0 : 1);
  });
});
