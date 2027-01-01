import { describe, expect, it } from 'vitest';
import { getClubArenaNavigation } from '../../src/config/clubArenaNavigation';
import {
  activeDrawerPath,
  drawerDestinations,
} from '../../src/components/navigation/drawerDestinations';

describe('Arena drawer destinations', () => {
  const clubId = 'kings-club';
  const member = getClubArenaNavigation({ clubId, clubRole: 'member' });
  const staff = getClubArenaNavigation({ clubId, clubRole: 'owner', canManageGames: true });
  const paths = (groups: typeof member) => groups.flatMap((g) => g.items.map((i) => i.path));
  const games = paths(staff).find((path) => path.includes('table-management'))!;
  it('keeps each allowed destination once, even in both memory lists', () => {
    const allowed = paths(staff);
    const groups = drawerDestinations(staff, [games, games], [games, ...allowed.slice(0, 4)], '');
    expect(groups[0].label).toBe('Pinned');
    expect(paths([groups[0]])).toEqual([games]);
    expect(paths([groups[1]])).toEqual(allowed.slice(0, 3));
    expect(paths(groups).sort()).toEqual([...new Set(allowed)].sort());
  });
  it('cannot promote a revoked, foreign or unknown path and searches the original labels', () => {
    const foreign = '/clubs/other/table-management';
    expect(paths(drawerDestinations(member, [games, foreign], ['/unknown', games], ''))).toEqual(
      paths(member)
    );
    expect(paths(drawerDestinations(staff, [games], [games], 'table management'))).toEqual([games]);
  });
  it('selects only the requested view and the deepest matching legal page', () => {
    const variants = [
      '/tournament-results?club=kings-club',
      '/tournament-results?filter=mine&type=spin&club=kings-club',
    ];
    expect(activeDrawerPath(variants, '/tournament-results', '?type=spin&filter=mine')).toBe(
      variants[1]
    );
    expect(activeDrawerPath(variants, '/tournament-results', '')).toBe(variants[0]);
    expect(activeDrawerPath(['/legal', '/legal/privacy'], '/legal/privacy/', '')).toBe(
      '/legal/privacy'
    );
  });
});
