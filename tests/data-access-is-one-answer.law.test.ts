/**
 * DATA ACCESS IS ONE ANSWER (Dan 2026-12-24)
 * ============================================================================
 * Owner, co-owner and admin read "Club Data"; super agents, agents and sub
 * agents read "Agent Data" (themselves and their downline only); players and
 * every other role get no Data door and no page.
 *
 * Why this broke: the footer and the page asked the database
 * (fn_ca_club_data_scope) while Club Operations and the route guard used a
 * separate staff role list. The lists disagreed - managers were offered a
 * door the page refused, and sub agents were refused (by the route guard) the
 * Agent Data the database grants. The footer also remembered its answer for
 * the whole session, so a role change did not reach it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sliceBetween } from './helpers/sourceWindow';
import {
  CLUB_DATA_CLUB_ROLES,
  CLUB_DATA_DOWNLINE_ROLES,
  clubDataScopeForRole,
  getClubNavigationCapabilities,
} from '../src/config/clubArenaNavigation';
import {
  getClubOperationItems,
  getRequiredClubOperationAccess,
} from '../src/config/clubOperationsNavigation';

const ROOT = join(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

function latestScopeSql(): string {
  const dir = join(ROOT, 'supabase/migrations');
  const file = readdirSync(dir)
    .sort()
    .reverse()
    .find((name) =>
      /CREATE OR REPLACE FUNCTION public\.fn_ca_club_data_scope\(/.test(
        readFileSync(join(dir, name), 'utf8')
      )
    );
  expect(file).toBeTruthy();
  const sql = readFileSync(join(dir, file!), 'utf8');
  const start = sql.indexOf('FUNCTION public.fn_ca_club_data_scope(');
  return sql.slice(start, sql.indexOf('$function$;', start));
}

function rolesBefore(sql: string, answer: string): string[] {
  const branch = sql
    .split('WHEN EXISTS(')
    .find((part) => part.includes('cm.role IN') && part.includes(`THEN '${answer}'`));
  expect(branch, answer).toBeTruthy();
  return [...branch!.match(/cm\.role IN \(([^)]*)\)/)![1].matchAll(/'([a-z_]+)'/g)]
    .map((m) => m[1])
    .sort();
}

describe('the navigation mirror is the database answer', () => {
  const sql = latestScopeSql();

  it('lists exactly the roles fn_ca_club_data_scope gives the whole club', () => {
    expect([...CLUB_DATA_CLUB_ROLES].sort()).toEqual(rolesBefore(sql, 'club'));
  });

  it('lists exactly the roles fn_ca_club_data_scope gives a downline', () => {
    expect([...CLUB_DATA_DOWNLINE_ROLES].sort()).toEqual(rolesBefore(sql, 'downline'));
  });

  it.each([
    ['owner', 'club'],
    ['co_owner', 'club'],
    ['admin', 'club'],
    ['super_agent', 'downline'],
    ['agent', 'downline'],
    ['sub_agent', 'downline'],
    ['manager', null],
    ['member', null],
    ['player', null],
    [null, null],
  ] as const)('%s reads %s', (role, scope) => {
    expect(clubDataScopeForRole(role)).toBe(scope);
  });
});

describe('every door says the same thing', () => {
  const door = (role: string) =>
    getClubOperationItems('kings-club', getClubNavigationCapabilities(role)).find(
      (item) => item.id === 'data'
    );

  it('names the door by scope and hides it from roles without Data', () => {
    expect(door('owner')?.label).toBe('Club Data');
    expect(door('admin')?.label).toBe('Club Data');
    expect(door('super_agent')?.label).toBe('Agent Data');
    expect(door('agent')?.label).toBe('Agent Data');
    expect(door('manager')).toBeUndefined();
    expect(door('player')).toBeUndefined();
  });

  it('follows the database answer over the role list once it lands', () => {
    const owner = getClubNavigationCapabilities('owner');
    const items = (dataScope: 'club' | 'downline' | null) =>
      getClubOperationItems('kings-club', { ...owner, dataScope }).find((i) => i.id === 'data');
    expect(items('downline')?.label).toBe('Agent Data');
    expect(items(null)).toBeUndefined();
  });

  it('lets ClubDataGuard, not a role list, decide the Data route', () => {
    expect(getRequiredClubOperationAccess('/clubs/kings-club/data')).toBeNull();
    expect(getRequiredClubOperationAccess('/clubs/kings-club/data/advanced')).toBe('control');
    const app = read('src/App.tsx');
    const route = sliceBetween(app, 'path="clubs/:clubId/data"', '<Route');
    expect(route).toContain('<ClubDataGuard>');
  });

  it('asks the database again instead of trusting a session-long memory', () => {
    const hook = read('src/hooks/useClubDataScope.ts');
    expect(hook).toContain("'MEMBER_ROLE_CHANGED'");
    expect(hook).toContain("'visibilitychange'");
    expect(hook).not.toMatch(/cached !== undefined\) return;/);
    expect(read('src/components/auth/ClubDataGuard.tsx')).toContain('fetchClubDataScope(');
    expect(read('src/hooks/useClubNavigationAccess.ts')).toContain('useClubDataScope(clubId)');
  });
});
