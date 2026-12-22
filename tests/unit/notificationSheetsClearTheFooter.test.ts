/**
 * The Notifications page's two sheets must paint ABOVE the bottom nav.
 *
 * Post-deploy run 51149069106 (2026-12-22): on the live page the Poker Arena
 * bottom nav intercepted the click meant for the Turned Off sheet's "Turn On"
 * button, so a player could not turn a notification type back on. Cause:
 * AppLayout's `.casinoStage` is `isolation: isolate` and lifts each page only
 * to `z-index: 1`, so a fixed sheet inside the page sat under the nav's 1000
 * whatever its own z-index. The welcome modal hit the same trap on 2026-10-05
 * (tests/unit/welcomeModalClearsTheFooter.test.ts).
 *
 * Static read on purpose: jsdom has no layout or stacking, so the honest pin is
 * the declarations that decide the paint order.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..', '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

function zIndexOf(css: string, selector: string): number {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = css.match(new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  expect(block, `${selector} rule not found`).not.toBeNull();
  const z = block![2].match(/z-index:\s*(\d+)/);
  expect(z, `${selector} declares no z-index`).not.toBeNull();
  return Number(z![1]);
}

describe('the notification sheets clear the footer', () => {
  const tsx = read('src/pages/NotificationsPage.tsx');
  const css = read('src/pages/NotificationsPage.css');
  const footer = zIndexOf(read('src/components/club/ClubBottomNav.module.css'), '.bottomNav');

  it('renders the sheet layer into <body>, out of the page stacking context', () => {
    expect(tsx).toMatch(/import \{ createPortal \} from 'react-dom'/);
    expect(tsx).toMatch(/createPortal\([\s\S]*?ca-notif--layer[\s\S]*?document\.body\s*\)/);
  });

  it('routes both sheets through that layer', () => {
    // The sheet's own opening tag is the structure: renderAboveTheFooter( must
    // open directly onto the <div> that carries the sheet's test id.
    for (const testId of ['ca-notif-action-sheet', 'ca-notif-muted-manager-sheet']) {
      expect(tsx, testId).toMatch(
        new RegExp(`return renderAboveTheFooter\\(\\s*<div\\b[^>]*\\bdata-testid="${testId}"`)
      );
    }
  });

  it('puts the layer above the bottom nav', () => {
    expect(zIndexOf(css, '.arena-workspace.arena-workspace.ca-notif--layer')).toBeGreaterThan(
      footer
    );
  });
});
