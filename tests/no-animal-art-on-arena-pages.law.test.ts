/**
 * NO ANIMALS ON THE POKER ARENA PAGES (Dan 2026-12-24)
 * ============================================================================
 * "FOR ANY AND ALL PAGES THAT HAVE AN 'ANIMAL' ON THEM, LIKE THE CLUB DATA
 * PAGE, THEY NEED TO BE REMOVED AND REPLACED WITH THE OTHER IMAGES THAT ARE
 * SAVED. 'CLUB DATA' SHOULD ALWAYS HAVE THE CLUB LOGO ON IT. ... IF ITS A CLUB
 * OWNER, CO OWNER OR ADMIN, IT SAYS 'CLUB DATA'; IF ITS A SUPER AGENT, AGENT OR
 * SUB AGENT, IT SAYS AGENT DATA."
 *
 * The animal plaques (silver wolf, golden eagle, jade dragon and the lion of
 * "Royal") were mast art on Club Data, Stats, the lobby views and the club
 * lobby designer. The files are gone and nothing in the client may name them.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HEADER_ART, resolveHeaderDesign } from '../src/components/lobby/clubLobbyCatalog';
import { getClubOperationItems } from '../src/config/clubOperationsNavigation';
import { getClubNavigationCapabilities } from '../src/config/clubArenaNavigation';

const ROOT = join(__dirname, '..');
const ANIMAL_ART =
  /silver-wolf|golden-eagle|jade-dragon|membership-royal|silverWolf|goldenEagle|jadeDragon/i;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(tsx?|css)$/.test(name)) out.push(path);
  }
  return out;
}

describe('no animal plaque on any Poker Arena page', () => {
  it('ships none of the animal plaque files', () => {
    for (const file of ['silver-wolf', 'golden-eagle', 'jade-dragon', 'royal']) {
      expect(
        existsSync(join(ROOT, `src/components/lobby/console-art/membership-${file}.webp`)),
        file
      ).toBe(false);
    }
  });

  it('names no animal plaque anywhere in the client source', () => {
    const offenders = walk(join(ROOT, 'src'))
      .filter((file) => ANIMAL_ART.test(readFileSync(file, 'utf8')))
      .map((file) => relative(ROOT, file));
    expect(offenders).toEqual([]);
  });

  it('offers no animal in the club lobby designer, and a saved one falls back', () => {
    expect(HEADER_ART.map(({ id }) => id).filter((id) => ANIMAL_ART.test(id))).toEqual([]);
    expect(resolveHeaderDesign({ art: 'membership-silver-wolf' }).art).toBe('membership');
  });
});

describe('Club Data wears the club logo and names the account', () => {
  const page = readFileSync(join(ROOT, 'src/pages/club/ClubDataSimplePage.tsx'), 'utf8');

  it('seats the club logo in the mast', () => {
    expect(page).toContain("select('name, avatar_url')");
    expect(page).toMatch(/emblem=\{\s*<span className=\{styles\.clubLogo\}/);
    expect(page).toContain('<ClubDashboardAvatar src={logo ?? undefined}');
  });

  it('labels the operations tab Club Data for control roles and Agent Data for agents', () => {
    const label = (role: string) =>
      getClubOperationItems('kings-club', getClubNavigationCapabilities(role)).find(
        (item) => item.id === 'data'
      )?.label;
    expect(label('owner')).toBe('Club Data');
    expect(label('co_owner')).toBe('Club Data');
    expect(label('admin')).toBe('Club Data');
    expect(label('super_agent')).toBe('Agent Data');
    expect(label('agent')).toBe('Agent Data');
    expect(label('member')).toBeUndefined();
    expect(label('player')).toBeUndefined();
  });
});

describe('Agent Data is the agent and their downline, never the upline or the club', () => {
  const migrations = readdirSync(join(ROOT, 'supabase/migrations')).sort();
  const latest = (fn: string) => {
    const file = [...migrations]
      .reverse()
      .find((name) =>
        new RegExp(`FUNCTION (public\\.)?${fn}\\(`).test(
          readFileSync(join(ROOT, 'supabase/migrations', name), 'utf8')
        )
      );
    expect(file, fn).toBeTruthy();
    return readFileSync(join(ROOT, 'supabase/migrations', file!), 'utf8');
  };

  it('walks the agent tree downward only, starting at the agent', () => {
    const sql = latest('fn_ca_club_data_downline');
    expect(sql).toContain('SELECT p_user WHERE p_user IS NOT NULL');
    expect(sql).toContain('SELECT e.child FROM tree t JOIN edges e ON e.parent = t.uid');
  });

  it('every Data reader narrows an agent to that tree', () => {
    for (const fn of ['ca_club_data_screen_union_basis', 'ca_club_data_player_totals']) {
      expect(latest(fn), fn).toMatch(
        /IF v_scope\s*=\s*'downline' THEN\s*v_users\s*:=\s*public\.fn_ca_club_data_downline\(p_club_id,\s*auth\.uid\(\)\)/
      );
    }
  });
});
