/**
 * LAW: Desktop core ergonomics (Phase 3A) preserves two-action all-in safety,
 * single keyboard ownership, non-modal widescreen chat docking, 2-in-1 fine
 * pointer support, multi-monitor DPR listening, and zero entry-chunk bleed.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

const FIT_HOOK = read('src/hooks/useDesktopTableFit.ts');
const FIT_LIB = read('src/lib/desktopTableFit.ts');
const ACTION_TSX = read('src/components/table/ActionPanel.tsx');
const ACTION_CSS = read('src/components/table/ActionPanel.css');
const SEAT_CSS = read('src/components/table/SeatSlot.css');
const CHAT_TSX = read('src/components/table/TableChat.tsx');
const KEYBOARD_TS = read('src/hooks/useTableKeyboard.ts');
const MAIN_TSX = read('src/main.tsx');

describe('desktop Phase 3A ergonomics and hardening invariants', () => {
  it('watches live multi-monitor DPR resolution shifts and F11 display-mode fullscreen', () => {
    expect(FIT_HOOK).toContain('resolution: ${dpr}dppx');
    expect(FIT_HOOK).toContain('(display-mode: fullscreen)');
    expect(FIT_LIB).toContain(
      "reason: 'browser_zoom' | 'os_display_scale' | 'short_viewport' | null"
    );
  });

  it('supports 2-in-1 touchscreen Windows laptops via any-pointer fine queries without :hover', () => {
    expect(ACTION_CSS).toContain('@media (any-hover: hover) and (any-pointer: fine)');
    expect(SEAT_CSS).toContain('@media (any-hover: hover) and (any-pointer: fine)');
    expect(ACTION_CSS.replace(/\/\*[\s\S]*?\*\//g, '')).not.toContain(':hover');
    expect(SEAT_CSS.replace(/\/\*[\s\S]*?\*\//g, '')).not.toContain(':hover');
  });

  it('normalizes Firefox DOM_DELTA_LINE wheel events and keeps exactly 2 all-in dispatch sites', () => {
    expect(ACTION_TSX).toContain('normalizeWheelDeltaPx');
    expect(ACTION_TSX).toContain('WHEEL_STEP_THRESHOLD_PX');
    expect(ACTION_TSX.match(/onAction\('allin'/g)?.length).toBe(2);
  });

  it('keeps docked widescreen TableChat non-modal and routes Escape blur cleanly', () => {
    expect(CHAT_TSX).toContain('aria-modal={isDockedDesktop ? undefined');
    expect(CHAT_TSX).toContain('if (!isOpen || isDockedDesktop) return;');
    expect(KEYBOARD_TS).toContain('onToggleCheatSheet');
    expect(KEYBOARD_TS).toContain('shouldBlockAction');
  });

  it('never statically imports desktopPreferences into src/main.tsx entry chunk', () => {
    expect(MAIN_TSX).not.toContain('desktopPreferences');
    expect(MAIN_TSX).not.toContain('DesktopShortcutSheet');
  });
});
