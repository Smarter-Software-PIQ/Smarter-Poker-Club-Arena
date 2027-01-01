import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import MinesGrid from '../../src/components/games/MinesGrid';

/* Mines is played only after it is won on Diamond Spins. A player who had not
   won it read "Preparing Your Board" for as long as the page was open. */
const board = { picked: [], mines: null, phase: 'idle' as const, busy: true, onPick: () => {} };

it('says the game has to be won, and never that a board is on its way', () => {
  render(<MinesGrid {...board} notWon />);
  expect(screen.getByText('Win This Game On Diamond Spins To Open The Board')).toBeTruthy();
  expect(screen.queryByText('Preparing Your Board')).toBeNull();
});

it('still says a board is being prepared when one is', () => {
  render(<MinesGrid {...board} />);
  expect(screen.getByText('Preparing Your Board')).toBeTruthy();
});
