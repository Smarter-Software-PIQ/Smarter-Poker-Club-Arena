/**
 * LAW: Desktop multi-tabling uses interactive 1x2 / 1x3 / 2x2 panes without
 * breaking mobile tile view, docks TableChat and HandHistory in widescreen
 * wings without displacing safe-area header rules, styles hover keycap badges
 * without altering Dan's action button heights, and wires Pop Out Table cleanly.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

const MTP_CSS = read('src/pages/MultiTablePage.css');
const MTP_TSX = read('src/pages/MultiTablePage.tsx');
const TAB_BAR_TSX = read('src/components/table/TableTabBar.tsx');
const CHAT_CSS = read('src/components/table/TableChat.css');
const HH_CSS = read('src/components/table/HandHistoryPanel.css');
const ACTION_CSS = read('src/components/table/ActionPanel.css');
const SEAT_CSS = read('src/components/table/SeatSlot.css');

describe('desktop multi-table, widescreen wing docking, and ergonomics invariants', () => {
  it('defines desktop interactive 1x2, 1x3, and 2x2 grid rules while preserving mobile scale(0.5)', () => {
    expect(MTP_CSS).toContain('.multi-table-grid--desktop-interactive');
    expect(MTP_CSS).toContain('.multi-table-grid--cols-2-row-1');
    expect(MTP_CSS).toContain('.multi-table-grid--cols-3-row-1');
    expect(MTP_CSS).toContain('.multi-table-grid--cols-2-row-2');
    expect(MTP_CSS).toMatch(
      /\.multi-table-grid__cell--interactive \.table-page\s*\{[\s\S]*?pointer-events:\s*auto;/
    );
    expect(MTP_CSS).toMatch(
      /\.multi-table-grid__cell \.table-page\s*\{[\s\S]*?transform:\s*scale\(0\.5\);/
    );
  });

  it('wires POP_OUT_TABLE from TableTabBar to MultiTablePage', () => {
    expect(TAB_BAR_TSX).toContain("action: 'POP_OUT_TABLE'");
    expect(MTP_TSX).toContain("payload?.action !== 'POP_OUT_TABLE'");
  });

  it('docks TableChat and HandHistoryPanel on >= 1280px strictly before the standalone header-padding blocks', () => {
    const chatDockAt = CHAT_CSS.indexOf('@media (min-width: 1280px) and (min-height: 600px)');
    const chatStandaloneAt = CHAT_CSS.indexOf('(display-mode: standalone)');
    expect(chatDockAt).toBeGreaterThan(-1);
    expect(chatDockAt).toBeLessThan(chatStandaloneAt);

    const hhDockAt = HH_CSS.indexOf('@media (min-width: 1280px) and (min-height: 600px)');
    const hhStandaloneAt = HH_CSS.indexOf('(display-mode: standalone)');
    expect(hhDockAt).toBeGreaterThan(-1);
    expect(hhDockAt).toBeLessThan(hhStandaloneAt);
  });

  it('gates desktop hover keycap badges and quick-inspect tooltips behind fine hover pointers', () => {
    expect(ACTION_CSS).toMatch(
      /@media \(hover: hover\) and \(pointer: fine\)\s*\{[\s\S]*?\.action-panel \.action-btn__shortcut/
    );
    expect(SEAT_CSS).toMatch(
      /@media \(hover: hover\) and \(pointer: fine\)\s*\{[\s\S]*?\.seat__hover-inspect\s*\{[\s\S]*?pointer-events:\s*none;/
    );
  });
});
