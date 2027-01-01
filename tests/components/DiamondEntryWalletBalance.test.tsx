import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({
  entry: null as {
    available: boolean;
    diamonds: number;
    entry_diamonds: number | null;
  } | null,
}));
vi.mock('../../src/hooks/useDiamondGamesEntry', () => ({
  useDiamondGamesEntry: () => mock,
}));
import DiamondsToChipsButton from '../../src/components/games/DiamondsToChipsButton';
describe('Diamond games wallet entry', () => {
  beforeEach(() => {
    mock.entry = { available: true, diamonds: 12345, entry_diamonds: 100 };
  });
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

  it('offers the club earning guide below the live shortfall and keeps Play separate', () => {
    const onGo = vi.fn();
    const card = () => (
      <DiamondsToChipsButton
        clubId="kings-club"
        onGo={onGo}
        size="large"
        alwaysShow
        className="promotions-diamond-games"
      />
    );
    const earn = () => screen.queryByRole('button', { name: 'Click Here To Earn More Diamonds' });
    mock.entry = null;
    const view = render(card());
    expect(earn()).toBeNull();
    mock.entry = { available: true, diamonds: 5, entry_diamonds: 25 };
    view.rerender(card());
    const play = screen.getByRole('button', { name: /Diamond Spins/ });
    expect(play.textContent).toContain('You Have 5 Diamonds, 25 Gets You In');
    expect(earn()?.previousElementSibling).toBe(play);
    fireEvent.click(earn()!);
    expect(onGo.mock.calls).toEqual([['/clubs/kings-club/earn-diamonds']]);
    fireEvent.click(play);
    expect(onGo).toHaveBeenLastCalledWith('/clubs/kings-club/wheel');
    mock.entry = { available: true, diamonds: 0, entry_diamonds: 50 };
    view.rerender(card());
    expect(play.textContent).toContain('You Have 0 Diamonds, 50 Gets You In');
    expect(earn()).toBeTruthy();
    mock.entry = { available: true, diamonds: 50, entry_diamonds: 50 };
    view.rerender(card());
    expect(earn()).toBeNull();
    expect(play.textContent).toContain('50 Diamonds Ready To Play');
  });
});
