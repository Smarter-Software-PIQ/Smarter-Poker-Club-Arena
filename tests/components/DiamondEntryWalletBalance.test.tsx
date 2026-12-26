import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../../src/hooks/useDiamondGamesEntry', () => ({
  useDiamondGamesEntry: () => ({
    entry: {
      available: true,
      diamonds: 12345,
      entry_diamonds: 100,
    },
  }),
}));
import DiamondsToChipsButton from '../../src/components/games/DiamondsToChipsButton';
describe('Diamond games wallet entry', () => {
  it('prints the actual whole Diamond balance in the wallet door and explanation', () => {
    render(<DiamondsToChipsButton clubId="club-a" onGo={vi.fn()} />);
    expect(screen.getByText('12,345')).toBeTruthy();
    expect(screen.getByText('12,345 Diamonds Ready To Play')).toBeTruthy();
    expect(screen.queryByText('12.3K')).toBeNull();
  });
  it('keeps the large Promotions card linked to this club and its exact balance', () => {
    const onGo = vi.fn();
    render(
      <DiamondsToChipsButton
        clubId="club-a"
        onGo={onGo}
        size="large"
        alwaysShow
        className="promotions-diamond-games"
      />
    );
    const card = screen.getByRole('button', { name: /Diamond Spins/i });
    expect(card.matches('.promotions-diamond-games .diamond-spins-entry[data-size="large"]')).toBe(
      true
    );
    expect(card.querySelector('.cb-action__sublabel')?.textContent).toBe(
      '12,345 Diamonds Ready To Play'
    );
    fireEvent.click(card);
    expect(onGo).toHaveBeenCalledWith('/clubs/club-a/wheel');
  });
});
