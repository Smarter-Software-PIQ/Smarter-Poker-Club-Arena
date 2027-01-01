/**
 * THE TOURNAMENT INFO BOX IS A COLLAPSIBLE DOCK UNDER THE ACTION BAR, AND THE
 * UPPER-RIGHT CORNER HOLDS THE LOBBY BUTTON (Dan 2026-10-04)
 *
 * "THE TOURNAMENT INFO BOX MUST NEVER BE DISPLAYED OVER THE TOP LIKE IT
 *  CURRENTLY IS. IT SHOULD BE A COLLAPSABLE BOX, UNDER THE 'ACTION BAR' ON THE
 *  BOTTOM OF THE PAGE (UNDER FOLD CHECK BET). IN THE UPPER RIGHT HAND CORNER
 *  WHERE '36 LEFT' IS SHOULD BE THE LOBBY BUTTON THAT OPENS UP TO THE
 *  TOURNAMENT LOBBY PAGE."
 *
 * From 2026-08-25 the level / blinds / countdown bar sat in the felt's
 * upper-right HUD corner, scaled to 0.74 on a phone and still lying across
 * the top seats. This law keeps it out of that corner for good, and keeps the
 * hand-state stability rule. Dan approved Cobalt on 2026-12-14 and explicitly
 * asked the user collapse control to reclaim table space and lower the actions.
 * On 2026-12-15 he replaced the tall tracker with action-height artwork,
 * with a two-pixel gap. The December 26 layout moves the inset above the art.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
const strip = (src: string) =>
  src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');

const PAGE = strip(read('src/pages/TablePage.tsx'));
const HUD = strip(read('src/components/tournament/TournamentHUD.tsx'));
const DOCK_CSS = strip(read('src/components/tournament/TournamentHUD.css'));
const HUD_LAYER_CSS = strip(read('src/components/table/TableHUD.css'));

const rule = (css: string, selector: string) => {
  const at = css.indexOf(selector);
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf('}', at));
};

describe('the box is not on the felt', () => {
  it('the upper-right corner holds no TournamentHUD', () => {
    const corner = PAGE.indexOf('upperRight={');
    const next = PAGE.indexOf('bottomLeft={', corner);
    expect(corner).toBeGreaterThan(-1);
    expect(next).toBeGreaterThan(corner);
    expect(PAGE.slice(corner, next)).not.toMatch(/<TournamentHUD/);
  });

  it('it is mounted once, directly above the action bar wrapper, told when it is off screen', () => {
    expect(PAGE.match(/<TournamentHUD/g)).toHaveLength(1);
    const dock = PAGE.indexOf('<TournamentHUD');
    const wrapper = PAGE.indexOf('<div className="action-panel-wrapper">');
    expect(wrapper).toBeGreaterThan(dock);
    expect(wrapper - dock).toBeLessThan(600);
    const mount = PAGE.slice(dock, PAGE.indexOf('/>', dock));
    expect(mount).toMatch(/hidden=\{!isVisible\}/);
    expect(mount).toMatch(/collapsed=\{tournamentDockCollapsed\}/);
    expect(mount).toMatch(/onToggleCollapsed=\{toggleTournamentDock\}/);
  });

  it('the expanded artwork matches the action height and reaches the bottom edge', () => {
    const base = rule(DOCK_CSS, '.table-page--tournament {');
    expect(base).toContain(
      '--sp-tdock-expanded: calc(var(--sp-action-btn-h, 70px) + var(--sp-tdock-safe))'
    );
    const dock = rule(DOCK_CSS, '.tournament-dock {');
    expect(dock).toMatch(/position:\s*fixed/);
    expect(dock).toContain('bottom: 0;');
    expect(dock).toContain('height: calc(var(--sp-tdock-now, 70px) - var(--sp-tdock-safe, 0px))');
    expect(dock).toContain('box-sizing: border-box');
    expect(dock).toMatch(/left:\s*0/);
    expect(dock).toMatch(/right:\s*0/);
    expect(dock).not.toMatch(/(^|[\s;{])top:/);
    // The scale rules that kept the old bar off the top seats went with it.
    expect(HUD_LAYER_CSS).not.toMatch(/tournament-hud-bar/);
  });

  it('the action bar and the pre-action bar stand on top of it', () => {
    expect(DOCK_CSS).toMatch(
      /\.table-page--tournament \.action-panel,\s*\.table-page--tournament \.pre-action-bar,\s*\.table-page--tournament \.action-panel-wrapper \{\s*padding-bottom:\s*calc\(\s*var\(--sp-tdock-clearance\)\s*\+\s*var\(--sp-tdock-now\)\s*\) !important;/
    );
  });

  it('reserves the final badge above the clock in the same scaled stage, away from top seats', () => {
    const css = strip(read('src/pages/TablePage.css'));
    const badge = rule(css, '.final-table-broadcast-hud {');
    expect(PAGE.match(/className="final-table-broadcast-hud"/g)).toHaveLength(1);
    const at = PAGE.indexOf('className="final-table-broadcast-hud"');
    expect(at).toBeGreaterThan(PAGE.indexOf('const tablePageStage ='));
    expect(at).toBeLessThan(PAGE.indexOf('<TournamentHUD'));
    expect(rule(css, ".table-page[data-final-table='true'] {")).toContain(
      '--sp-final-badge-h: 21px'
    );
    expect(badge).toContain('position: fixed');
    expect(badge).toContain('height: var(--sp-final-badge-h)');
    expect(badge).toContain('bottom: var(--sp-tdock-now)');
    expect(badge).not.toMatch(/\btop:/);
  });

  it('adds two rendered pixels to the inset above the dock through phone zoom and desktop scale', () => {
    const shared = rule(
      DOCK_CSS,
      '.table-page--tournament,\n.table-page--tournament > .table-page__stage {'
    );
    expect(shared).toMatch(
      /--sp-tdock-gap:\s*calc\(\s*2px\s*\*\s*var\(--sp-table-menu-scale,\s*1\)\s*\/\s*var\(--sp-desktop-fit-scale,\s*1\)\s*\)/
    );
    expect(shared).toContain(
      '--sp-tdock-clearance: calc(var(--sp-tdock-gap) + var(--sp-final-badge-h, 0px))'
    );
    const closedStage = rule(
      DOCK_CSS,
      ".table-page--tournament[data-tdock='closed'] > .table-page__stage {"
    );
    expect(closedStage).toContain('--sp-tdock-gap: 0px');
    expect(closedStage).toContain('--sp-tdock-clearance: var(--sp-tdock-safe)');
  });
});

describe('the user collapse preference reclaims space without following hand state', () => {
  it('the flag is shared by every table, remembered, and published on each page root', () => {
    // ONE value for every table open in this tab, so collapsing the dock on
    // one tournament tab collapses it on all of them.
    expect(PAGE).toMatch(
      /const tournamentDockCollapsed = useSyncExternalStore\(\s*subscribeTournamentDock,/
    );
    expect(read('src/lib/tournamentDockStore.ts')).toMatch(/localStorage\.setItem\(KEY/);
    expect(PAGE).toMatch(
      /data-tdock=\{\s*tableState\.isTournament && tableState\.tournamentId\s*\? tournamentDockClosed \|\| tournamentDockCollapsed\s*\? 'collapsed'\s*: 'expanded'\s*: undefined\s*\}/
    );
  });

  it('the felt and action bars reserve the same current dock height', () => {
    const base = rule(DOCK_CSS, '.table-page--tournament {');
    expect(base).toContain('--sp-tdock-reserve: var(--sp-tdock-now)');
    expect(base).toContain('--sp-tdock-collapsed: 44px');
    const shared = rule(
      DOCK_CSS,
      '.table-page--tournament,\n.table-page--tournament > .table-page__stage {'
    );
    expect(shared).toMatch(
      /--sp-action-reserve:\s*calc\(\s*var\(--sp-bottom-row-h, 96px\) \+ var\(--sp-tdock-clearance\) \+ var\(--sp-tdock-reserve\)/
    );
    const collapsed = rule(DOCK_CSS, ".table-page--tournament[data-tdock='collapsed'] {");
    expect(collapsed).toContain(
      '--sp-tdock-now: calc(var(--sp-tdock-collapsed) + var(--sp-tdock-safe))'
    );
    const closed = rule(DOCK_CSS, ".table-page--tournament[data-tdock='closed'] {");
    expect(closed).toContain('--sp-tdock-now: 0px');
    expect(closed).toContain('--sp-tdock-clearance: var(--sp-tdock-safe)');
    expect(PAGE).toContain('onRestore={handleRestoreTournamentDock}');
    expect(PAGE).toMatch(
      /const handleRestoreTournamentDock = useCallback\(\(\) => \{\s*setTournamentDockCollapsedForTable\(false\);\s*setTournamentDockClosed\(false\);/
    );
    expect(rule(DOCK_CSS, '.tournament-dock-restore {')).toContain(
      'height: var(--sp-tdock-collapsed, 44px)'
    );
    expect(PAGE).toMatch(/tableState\.isTournament \? ' table-page--tournament' : ''/);
    expect(DOCK_CSS.match(/--sp-action-reserve:/g)).toHaveLength(1);
    expect(DOCK_CSS.match(/--sp-tdock-reserve:/g)).toHaveLength(1);
  });

  it('uses two readable groups and the same painted Cobalt frame as the break screen', () => {
    const breakScreen = strip(read('src/components/table/TournamentBreakScreen.tsx'));
    const cobaltFrame = strip(read('src/components/tournament/TournamentCobaltFrame.tsx'));
    const cobaltCss = strip(read('src/components/tournament/TournamentCobalt.css'));
    expect(HUD).toContain('tournament-dock__primary');
    expect(HUD).toContain('tournament-dock__standings');
    expect(HUD).toContain("import './TournamentCobalt.css'");
    expect(HUD).toContain("data-closable={close ? 'true' : undefined}");
    expect(cobaltFrame).toContain("import './TournamentCobalt.css'");
    expect(HUD).toMatch(
      /import\s*\{\s*TournamentCobaltFrame\s*\}\s*from '\.\/TournamentCobaltFrame'/
    );
    expect(HUD).toContain('<TournamentCobaltFrame />');
    expect(breakScreen).toContain('TournamentCobalt.css');
    expect(breakScreen).toContain("from '../tournament/TournamentCobaltFrame'");
    expect(breakScreen).toContain('<TournamentCobaltFrame variant="break" />');
    const chrome = rule(cobaltCss, '.tournament-cobalt__chrome {');
    expect(chrome).toMatch(/position:\s*absolute/);
    expect(chrome).toMatch(/inset:\s*0/);
    expect(chrome).toMatch(/pointer-events:\s*none/);
    expect(chrome).toMatch(/z-index:\s*-1/);
    const dockRule = rule(DOCK_CSS, '.tournament-dock {');
    expect(dockRule).toMatch(/isolation:\s*isolate/);
    const closableChevron = rule(
      DOCK_CSS,
      ".tournament-dock[data-closable='true'] .tournament-dock__chevron {"
    );
    expect(closableChevron).toMatch(/right:\s*46px/);
    expect(DOCK_CSS).toContain('var(--cobalt-text)');
    expect(DOCK_CSS).not.toContain('tournament-rebuy-notice');
  });

  it('tapping the dock toggles it; collapsed is one line, open is every figure', () => {
    expect(HUD).toMatch(/data-collapsed=\{collapsed \? 'true' : 'false'\}/);
    expect(HUD).toMatch(/onClick=\{toggle\}/);
    expect(HUD).toMatch(/aria-expanded=\{!collapsed\}/);
    expect(HUD).toMatch(/\{!collapsed && \(\s*<div className="tournament-dock__row">/);
    for (const label of ["'Level'", 'Blinds', 'Rank', 'Left', "? 'Prize' : 'Avg'"]) {
      expect(HUD, label).toContain(label);
    }
    // The collapsed line carries the three figures a player glances at.
    expect(HUD).toMatch(/const statusLine = collapsed\s*\? \[\s*levelText,\s*blindsText/);
    expect(HUD).toMatch(/clockText,/);
  });
});

describe('the action bar corner holds the lobby button (Dan 2026-11-01)', () => {
  /* "THE LOBBY BUTTON IS 100% ALWAYS SUPPOSED TO BE IN THE RIGHT CORNER IN THE
     ACTION BAR AT THE TOP, NOT RANDOMLY INSIDE THE POKER TABLE PAGE." The
     LOBBY plate renders in MultiTablePage's tab-bar strip, hamburger-sized
     (`--mtp-lobby-w: var(--sp-tabbar-control)`), for tournaments and must-move
     cash alike, and never on the felt. */
  const MTP = strip(read('src/pages/MultiTablePage.tsx'));
  const MTP_CSS = strip(read('src/pages/MultiTablePage.css'));

  it('a tournament tab shows the hamburger-sized LOBBY plate in the strip and it opens the tournament lobby', () => {
    expect(MTP).toMatch(/\(activeClusterId \|\| activeIsTournament\) && !isTileView && \(/);
    expect(MTP).toMatch(/masterBus\.emit\('OPEN_TOURNAMENT_LOBBY', \{ tableId: activeTableId \}\)/);
    expect(MTP).toMatch(/const tableLobbyTitle = activeIsTournament\s*\? 'Tournament Lobby'/);
    expect(MTP).toContain('aria-label={`Open ${tableLobbyTitle}`}');
    expect(MTP).toMatch(/import lobbyButtonArt from '\.\.\/assets\/lobby-button\.webp';/);
    const size = rule(MTP_CSS, '.multi-table-page__tab-bar-wrapper,\n.mtp-lobby-btn {');
    expect(size).toMatch(/--mtp-lobby-w:\s*var\(--sp-tabbar-control\)/);
  });

  it('the table page answers the strip and keeps no lobby button on the felt', () => {
    expect(PAGE).toMatch(/useMasterBusSubscription\('OPEN_TOURNAMENT_LOBBY', \(event\) => \{/);
    expect(PAGE).toMatch(/setShowTournamentLobby\(true\)/);
    const corner = PAGE.slice(PAGE.indexOf('upperRight={'), PAGE.indexOf('bottomLeft={'));
    expect(corner).not.toMatch(/tournament-lobby-corner-btn|lobbyButtonArt/);
    expect(DOCK_CSS).not.toMatch(/\.tournament-lobby-corner-btn \{/);
  });
});

describe('the dock holds its band from first paint, and every table shares one toggle', () => {
  it('draws its frame while the tournament row is still loading; only an off-screen table draws nothing', () => {
    expect(HUD).toMatch(/if \(hidden\) return null;/);
    expect(HUD).not.toMatch(/if \(hidden \|\| !row\) return null;/);
    expect(HUD).toMatch(
      /if \(!row\) \{\s*return \(\s*<div\s+className="tournament-dock tournament-dock--loading tournament-cobalt"/
    );
  });

  it('one toggle moves every subscriber', async () => {
    const store = await import('../src/lib/tournamentDockStore');
    store.resetTournamentDockStoreForTests();
    const before = store.tournamentDockCollapsed();
    let aSaw = 0;
    let bSaw = 0;
    const offA = store.subscribeTournamentDock(() => aSaw++);
    const offB = store.subscribeTournamentDock(() => bSaw++);
    store.toggleTournamentDockCollapsed();
    expect(store.tournamentDockCollapsed()).toBe(!before);
    expect([aSaw, bSaw]).toEqual([1, 1]);
    offA();
    store.toggleTournamentDockCollapsed();
    expect([aSaw, bSaw]).toEqual([1, 2]);
    expect(store.tournamentDockCollapsed()).toBe(before);
    offB();
    store.resetTournamentDockStoreForTests();
  });
});
