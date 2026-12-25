/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PHASE 3B — PRO MULTI-TABLING & POP-OUT RELIABILITY LAW
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Pins the Phase 3B desktop multi-tabling invariants in MultiTablePage and
 * desktopMultiTable / desktopPopoutRelay:
 *   1. Per-table mute gates EVERY audio alert tier (5s timer warning and
 *      background turn-start chime) via shouldPlayTableAudioAlert — no bypass.
 *   2. Pop-out blocker detection always exposes the 1-click Side-By-Side
 *      fallback banner and restores clamped multi-monitor coordinates.
 *   3. There is no Action Queue (Dan 2026-12-22: "remove the action que all
 *      together... it shouldn't appear on the table"). Hover-focus stays opt-in
 *      and idle panes stay paced.
 *   4. Single notification leadership prevents duplicate OS Web Notifications
 *      across main and pop-out windows, and src/main.tsx stays untouched.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

describe('LAW: Phase 3B pro desktop multi-tabling & pop-out reliability', () => {
  const multiTsx = read('src/pages/MultiTablePage.tsx');
  const multiCss = read('src/pages/MultiTablePage.css');
  const multiLib = read('src/lib/desktopMultiTable.ts');
  const mainTsx = read('src/main.tsx');

  it('closes per-table mute bypasses for timer warnings and background turn chimes', () => {
    expect(multiTsx).toContain('shouldPlayTableAudioAlert');
    expect(multiTsx).not.toMatch(
      /if \(soundService\.isEnabled\(\)\) soundService\.playTimerWarning\(\);/
    );
    expect(multiTsx).not.toMatch(
      /if \(soundService\.isEnabled\(\)\) soundService\.playChatMessage\(\);/
    );
    expect(multiTsx).toContain('multi-table-grid__pane-btn--muted');
  });

  it('wires pop-out blocker fallback banner, coordinate persistence, and BroadcastChannel relay', () => {
    expect(multiLib).toContain('clampPopoutGeometry');
    expect(multiLib).toContain('readStoredPopoutGeometry(tableId)');
    expect(multiTsx).toContain('multi-table-page__popout-blocked');
    expect(multiTsx).toContain('Switch To Side-By-Side');
    expect(multiTsx).toContain('createDesktopPopoutRelay');
    expect(multiTsx).toContain('POPOUT_FOCUS');
    expect(multiTsx).toContain('POPOUT_MUTE_SYNC');
    expect(multiTsx).toContain('isNotificationLeader');
  });

  it('wires hover-focus opt-in, and idle-pane frame pacing without CSS :hover', () => {
    expect(multiTsx).toContain('desktopPrefs.actOnHoveredTable');
    expect(multiTsx).toContain('multi-table-grid__cell--idle-pane');
    expect(multiCss).toContain('.multi-table-grid__cell--idle-pane');
    expect(multiCss).toContain('animation-play-state: paused');
    const strippedCss = multiCss.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(strippedCss).not.toContain(':hover');
  });

  it('there is no Action Queue: no bar, badge, shortcut or announcement (Dan 2026-12-22)', () => {
    const sheet = read('src/components/table/DesktopShortcutSheet.tsx');
    // Comments may still say why it went (and why the older one did, 2026-08-28).
    const code = (source: string) =>
      source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
    for (const source of [multiTsx, multiCss, multiLib, sheet])
      expect(code(source)).not.toMatch(
        /Action Queue|urgent-?(action)?-?(queue|strip|pill|rank)|Alt\+U|KeyU/i
      );
    // The tab itself still says which table is waiting.
    const tabBar = read('src/components/table/TableTabBar.tsx');
    expect(tabBar).toContain("isMyTurn ? ', Your Turn' : ''");
  });

  it('keeps Phase 3B modules out of the initial entry chunk', () => {
    expect(mainTsx).not.toContain('desktopPopoutRelay');
    expect(mainTsx).not.toContain('desktopMultiTable');
    expect(mainTsx).not.toContain('desktopPreferences');
  });
});
