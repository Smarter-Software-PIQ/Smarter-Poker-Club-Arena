/**
 * #SmarterDesign batch L1 scoping guard: TournamentLobbyPage, ArenaAccessBoundary,
 * ClubWelcomePackage, and ClubLaunchProgress keep all arena workspace rules scoped
 * under .arena-workspace with zero gradients, zero corner radii, zero painted
 * shadows, and zero :hover, while preserving the locked Club Lobby machine.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

const SCOPED_SHEETS = [
  'src/pages/tournament/TournamentLobbyPage.module.css',
  'src/components/club/ClubLaunchProgress.css',
] as const;

describe('Batch L1 #SmarterDesign arena dress stays scoped and clean', () => {
  it.each(SCOPED_SHEETS)('%s has no gradients, radii, painted shadows, or :hover', (rel) => {
    const css = stripComments(read(rel));
    expect(css).not.toMatch(/(?:linear|radial|conic)-gradient/i);
    expect(css).not.toMatch(/:hover\b/);
    expect(css).not.toMatch(/box-shadow\s*:\s+(?!none\b)/i);
    const radii = [...css.matchAll(/border-radius\s*:\s*([^;}]+)/gi)].filter(
      (m) => !/^0(?:[a-z%]+)?(?:\s*!important)?$/i.test(m[1].trim())
    );
    expect(radii).toEqual([]);
  });

  it('DiamondArenaShell.css and ClubWelcomePackage.css keep arena rules free of gradients, radii, and :hover', () => {
    for (const rel of [
      'src/components/arena/DiamondArenaShell.css',
      'src/components/club/ClubWelcomePackage.css',
    ]) {
      const css = stripComments(read(rel));
      expect(css).not.toMatch(/(?:linear|radial|conic)-gradient/i);
      expect(css).not.toMatch(/:hover\b/);
      expect(css).not.toMatch(/box-shadow\s*:\s+(?!none\b)/i);
      const radii = [...css.matchAll(/border-radius\s*:\s*([^;}]+)/gi)].filter(
        (m) => !/^0(?:[a-z%]+)?(?:\s*!important)?$/i.test(m[1].trim())
      );
      expect(radii).toEqual([]);
    }
  });

  it('TournamentLobbyPage and ClubHomePage boundary/opening surfaces carry zero page-section SpadeConsoles', () => {
    const lobby = read('src/pages/tournament/TournamentLobbyPage.tsx');
    expect(lobby).toContain('arena-workspace');
    expect(lobby).toContain('<ArenaWorkspaceHeader');
    expect(lobby).not.toContain('RewardsSurfaceHeader');
    expect(lobby).not.toContain('CasinoSurfaceHeader');

    const boundary = read('src/components/arena/ArenaAccessBoundary.tsx');
    expect(boundary).toContain('arena-workspace');
    expect(boundary).toContain('<ArenaWorkspaceHeader');
    expect(boundary).not.toContain('<SpadeConsole');

    const launch = read('src/components/club/ClubLaunchProgress.tsx');
    expect(launch).toContain('arena-workspace');
    expect(launch).not.toContain('<SpadeConsole');

    const welcome = read('src/components/club/ClubWelcomePackage.tsx');
    expect(welcome).toContain('arena-workspace');
    /* Only the reset confirmation modal popup keeps SpadeConsole (with onClose). */
    const consoles = [...welcome.matchAll(/<SpadeConsole\b[\s\S]*?>/g)];
    expect(consoles).toHaveLength(1);
    expect(consoles[0][0]).toContain('onClose=');
  });

  it('ClubHomePage preserves the locked Club Lobby machine untouched', () => {
    const clubHome = read('src/pages/ClubHomePage.tsx');
    expect(clubHome).toContain('className="club-home club-home--unified-mobile"');
    expect(clubHome).toContain('<ClubIdentityCard');
    expect(clubHome).toContain('<ClubLobbyCommandTop');
    expect(clubHome).toContain('<LobbyTable');
  });
});
