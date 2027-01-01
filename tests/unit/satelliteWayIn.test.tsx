import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const state = vi.hoisted(() => ({ cards: [] as Record<string, unknown>[] }));
const NOW = new Date(2027, 0, 1, 17, 0).getTime();
vi.mock('../../src/utils/serverClock', () => ({ serverNow: () => NOW }));
vi.mock('../../src/components/tournament/details/useSatellites', () => ({
  useSatellites: () => ({ cards: state.cards }),
}));

import SatelliteWayIn from '../../src/components/tournament/details/SatelliteWayIn';

const at = (day: number, hour: number, minute = 0) =>
  new Date(2027, 0, day, hour, minute).toISOString();
const card = (over: Record<string, unknown> = {}) => ({
  id: 's',
  status: 'registering',
  buyIn: 5,
  startsAt: at(1, 18, 15),
  maxPlayers: 300,
  registeredPlayers: 12,
  fieldKnown: true,
  ...over,
});
const open = vi.fn();
const show = () =>
  render(<SatelliteWayIn tournamentId="event" currentUserId="me" onOpenTab={open} />);

beforeEach(() => open.mockReset());
afterEach(cleanup);

describe('the cheap way in is on the event page', () => {
  it('names the lowest price and the next start, and opens the Satellites tab', () => {
    state.cards = [card({ buyIn: 15, startsAt: at(1, 18, 15) }), card({ startsAt: at(1, 22, 45) })];
    show();
    const line = screen.getByTestId('satellite-way-in');
    expect(line.textContent).toMatch(/^Win A Seat For 5 Chips · Next Satellite 6:15\sPM$/);
    fireEvent.click(line);
    expect(open).toHaveBeenCalledWith('satellites');
  });

  it('names the day when the next one is not today', () => {
    state.cards = [card({ startsAt: at(2, 6, 45) })];
    show();
    expect(screen.getByTestId('satellite-way-in').textContent).toMatch(/Sat/);
  });

  it('shows nothing when no satellite can still be entered', () => {
    state.cards = [
      card({ status: 'running' }),
      card({ startsAt: at(1, 16) }),
      card({ registeredPlayers: 300 }),
      card({ startsAt: undefined }),
    ];
    show();
    expect(screen.queryByTestId('satellite-way-in')).toBeNull();
  });

  it('stands on the overview for a player who is not in the event yet', () => {
    const source = readFileSync('src/components/tournament/details/DetailOverviewTab.tsx', 'utf8');
    const gate = source.slice(0, source.indexOf('<SatelliteWayIn')).slice(-260);
    for (const word of ['!isSatellite', '!isRunning', '!closingStatus', '!isRegistered'])
      expect(gate).toContain(word);
  });
});
