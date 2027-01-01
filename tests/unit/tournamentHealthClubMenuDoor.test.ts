/**
 * The Tournament Health door for the people who run a club (owner order,
 * 2026-12-30). The page shipped listed only under Platform Operations, which a
 * club owner, co-owner or admin who is not platform staff never sees. Inside a
 * club they run, the Club Operations group now carries the door; nobody else
 * gets it, and platform staff keep exactly one.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getClubArenaNavigation } from '../../src/config/clubArenaNavigation';

const CLUB = 'kings-club';
const DOOR = 'Tournament Health';

const doors = (clubRole: string | null, isPlatformStaff = false, clubId: string | null = CLUB) =>
  getClubArenaNavigation({ clubId: clubId ?? undefined, clubRole, isPlatformStaff }).flatMap(
    (group) =>
      group.items
        .filter((item) => item.label === DOOR)
        .map((item) => ({ group: group.label, item }))
  );

describe('Tournament Health is in the club menu of the people who run the club', () => {
  it.each(['owner', 'co_owner', 'admin'])('shows the door to a club %s', (role) => {
    const found = doors(role);
    expect(found).toHaveLength(1);
    expect(found[0].group).toBe('Club Operations');
    // The page reads every club the caller runs, so the path names no club.
    expect(found[0].item.path).toBe('/tournament-health');
    expect(found[0].item.description).toBe(
      'Every Running Tournament In Your Clubs, And Whether Its Tables Are Dealing'
    );
  });

  it.each(['manager', 'super_agent', 'agent', 'sub_agent', 'member', null])(
    'does not show the door to a club %s',
    (role) => {
      expect(doors(role)).toHaveLength(0);
    }
  );

  it('lists the door once for platform staff, under Platform Operations', () => {
    for (const role of ['owner', 'member', null]) {
      const found = doors(role, true);
      expect(found).toHaveLength(1);
      expect(found[0].group).toBe('Platform Operations');
    }
  });

  it('is not offered outside a club to someone who is not platform staff', () => {
    expect(doors('owner', false, null)).toHaveLength(0);
  });

  it('opens a route that needs sign-in and nothing else', () => {
    const app = readFileSync(join(__dirname, '../../src/App.tsx'), 'utf8');
    const route = app.slice(app.indexOf('path="tournament-health"'));
    const element = route.slice(0, route.indexOf('/>', route.indexOf('<TournamentHealthPage')));
    expect(element).toContain('<AuthGuard>');
    expect(element).not.toContain('PlatformStaffGuard');
  });
});
