import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A GAME LINK IS OFFERED TO WHOEVER MAY OPEN ONE (2026-12-31). In a club on its
 * own, the tournament lobby offered "Create Tournament" and the club dashboard
 * "New Table" to everybody who could see them, players and agents too, because
 * they asked only whether the club was in a union. The page behind them refused.
 */
const rpc = vi.fn();
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => {
      const answer = rpc(...args);
      return Object.assign(answer, { abortSignal: () => answer });
    },
  },
}));
vi.mock('../../src/utils/clubIdResolver', () => ({
  isUUID: () => true,
  resolveClubUUID: async (id: string) => id,
}));
import { useCanCreateClubGames } from '../../src/hooks/useCanCreateClubGames';

function Link({ club = 'club', user = 'me' }: { club?: string; user?: string | null }) {
  return <p>{useCanCreateClubGames(club, user) ? 'offered' : 'hidden'}</p>;
}

describe('the link to a club’s create page', () => {
  beforeEach(() => rpc.mockReset());

  it.each([
    ['the staff of a club on its own', { allowed: true, union_id: null, reason: 'ok' }, 'offered'],
    [
      'its players and agents',
      { allowed: false, union_id: null, reason: 'not_owner_or_admin' },
      'hidden',
    ],
    [
      'the staff of a union club',
      { allowed: false, union_id: 'u', reason: 'union_only' },
      'hidden',
    ],
    // They create on the union's own screens.
    ['the union’s operator', { allowed: true, union_id: 'u', reason: 'ok' }, 'hidden'],
  ])('is right for %s', async (_who, data, shown) => {
    rpc.mockResolvedValue({ data, error: null });
    render(<Link />);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('fn_game_creation_access', { p_club_id: 'club' })
    );
    await waitFor(() => expect(screen.getByText(shown)).toBeTruthy());
  });

  it('is hidden until the answer is yes, when it cannot be read, and for another club', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    const view = render(<Link />);
    expect(screen.getByText('hidden')).toBeTruthy();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(screen.getByText('hidden')).toBeTruthy();
    rpc.mockResolvedValue({ data: { allowed: true, union_id: null, reason: 'ok' }, error: null });
    view.rerender(<Link club="mine" />);
    await screen.findByText('offered');
    let answer: (value: unknown) => void = () => {};
    rpc.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    view.rerender(<Link club="another" />);
    expect(screen.getByText('hidden')).toBeTruthy();
    answer({ data: null, error: null });
  });

  it('is the only way a page offers it', () => {
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? files(path) : path.endsWith('.tsx') ? [path] : [];
      });
    // ClubDetailPage and its palette have no route. CreateTablePage is the page itself.
    const known = ['ClubDetailPage.tsx', 'AdminCommandPalette.tsx', 'CreateTablePage.tsx'];
    const offering = files('src').filter(
      (path) =>
        !known.some((name) => path.endsWith(name)) &&
        /(?:to=\{|navigate\()`\/clubs\/\$\{clubId\}\/create-table/.test(readFileSync(path, 'utf8'))
    );
    expect(offering.length).toBeGreaterThan(0);
    for (const path of offering)
      expect(readFileSync(path, 'utf8'), path).toContain('useCanCreateClubGames(');
  });
});
