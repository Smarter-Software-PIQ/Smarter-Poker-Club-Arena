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
import { RETIRED_ANIMAL_CLUB_LOGO_FILES, resolveClubLogoUrl } from '../src/utils/clubLogo';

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

let cachedSrcEntries: Array<{ file: string; text: string }> | null = null;
function srcEntries(): Array<{ file: string; text: string }> {
  if (!cachedSrcEntries) {
    cachedSrcEntries = walk(join(ROOT, 'src')).map((file) => ({
      file: relative(ROOT, file),
      text: readFileSync(file, 'utf8'),
    }));
  }
  return cachedSrcEntries;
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
    const offenders = srcEntries()
      .filter(({ text }) => ANIMAL_ART.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  }, 90_000);

  it('offers no animal in the club lobby designer, and a saved one falls back', () => {
    expect(HEADER_ART.map(({ id }) => id).filter((id) => ANIMAL_ART.test(id))).toEqual([]);
    expect(resolveHeaderDesign({ art: 'membership-silver-wolf' }).art).toBe('membership');
  });
});

describe('no animal club logo is offered, shipped or drawn', () => {
  const ANIMAL_NAME =
    /wolf|lion|eagle|dragon|phoenix|knight|horse(?!shoe)|bear|tiger|shark|bull|fox|hawk|snake|owl/i;
  const catalog = (path: string, pattern: RegExp) => {
    const body = pattern.exec(readFileSync(join(ROOT, path), 'utf8'))?.[1];
    expect(body, path).toBeTruthy();
    return {
      files: [...body!.matchAll(/file: '([^']+)'/g)].map((m) => m[1]),
      names: [...body!.matchAll(/name: '([^']+)'/g)].map((m) => m[1]),
      ids: [...body!.matchAll(/id: '([^']+)'/g)].map((m) => m[1]),
    };
  };
  const pickers = [
    catalog('src/components/ClubLogoSelector.tsx', /const PRESET_LOGOS = \[([\s\S]*?)\];/),
    catalog(
      'src/components/modals/CreateClubModal.tsx',
      /export const DEFAULT_CLUB_LOGOS = \[([\s\S]*?)\] as const;/
    ),
  ];

  it('ships none of the retired animal crest files', () => {
    for (const file of RETIRED_ANIMAL_CLUB_LOGO_FILES) {
      expect(existsSync(join(ROOT, 'public/club-logos', file)), file).toBe(false);
    }
  });

  it('every shipped crest is a kept crest', () => {
    const shipped = readdirSync(join(ROOT, 'public/club-logos'));
    expect(shipped.length).toBeGreaterThan(0);
    for (const file of shipped) {
      expect(resolveClubLogoUrl(`/club-logos/${file}`), file).toBe(`/club-logos/${file}`);
    }
  });

  it('neither logo picker offers an animal, and every offered crest exists', () => {
    for (const { files, names, ids } of pickers) {
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        expect(resolveClubLogoUrl(file), file).toBe(file);
        expect(existsSync(join(ROOT, 'public', file)), file).toBe(true);
      }
      expect([...names, ...ids].filter((label) => ANIMAL_NAME.test(label))).toEqual([]);
    }
  });

  it('no client source names a retired crest path', () => {
    const retired = new RegExp(
      `club-logos/(?:${RETIRED_ANIMAL_CLUB_LOGO_FILES.map((f) => f.replace('.', '\\.')).join('|')})`
    );
    const offenders = srcEntries()
      .filter(({ text }) => retired.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  }, 90_000);

  it('every component that draws a stored club logo reads it through the resolver', () => {
    for (const path of [
      'src/components/club/ClubDashboardAvatar.tsx',
      'src/components/club/ClubCardPanel.tsx',
      'src/components/club/CashierClubSwitcher.tsx',
      'src/components/clubs/ClubDiscovery.tsx',
      'src/components/tournament/details/UnionsTab.tsx',
      'src/components/union/UnionWalletModal.tsx',
      'src/components/ClubLogoSelector.tsx',
      'src/pages/InvitePage.tsx',
      'src/pages/ClubDetailPage.tsx',
      'src/pages/ClubHomePage.tsx',
      'src/pages/ClubSettingsPage.tsx',
      'src/pages/CashierTradePage.tsx',
      'src/pages/SearchPage.tsx',
      'src/pages/club/ClubDataSimplePage.tsx',
      'src/services/ClubInviteService.ts',
      'src/services/ClubCardBackfill.ts',
    ]) {
      expect(readFileSync(join(ROOT, path), 'utf8'), path).toMatch(
        /import \{[^}]*\b(resolveClubLogoUrl|isRetiredClubLogo)\b[^}]*\} from '[./]+utils\/clubLogo'/
      );
    }
  });
});

describe('Club Data wears the club logo and names the account', () => {
  const page = readFileSync(join(ROOT, 'src/pages/club/ClubDataSimplePage.tsx'), 'utf8');

  it('seats the club logo in the mast', () => {
    expect(page).toContain("select('name, avatar_url')");
    expect(page).toMatch(/emblem=\{\s*<span className=\{styles\.clubLogo\}/);
    expect(page).toMatch(/<ClubDashboardAvatar\s+src=\{logo \?\? undefined\}[^>]*\bpriority\b/);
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
