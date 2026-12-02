/**
 * LEGACY HOME SCREEN INSTALLS KEEP THE GLOBAL HEADER SHARP (2026-12-02)
 *
 * Dan's iPhone screenshot: the top chrome rail of the global header was soft
 * in the Home Screen app on every page. Root cause: an installed icon keeps
 * the status-bar presentation it was added with. Icons added while the site
 * declared black-translucent run the page beneath the status bar, and there
 * iOS 26+ draws its scroll-edge blur about 43pt past the status bar whatever
 * the page paints (https://github.com/rexdotsh/ios-pwa-top-blur).
 *
 * Only in that state (iOS standalone, safe-area-inset-top above 0) the black
 * band, the padding and the hit plane grow together by 44px. With inset 0 the
 * min() term is 0, so icons added without the key, Safari, desktop and the
 * native shell are unchanged.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const css = readFileSync(
  join(ROOT, 'src/components/navigation/GlobalHeader.module.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '');

const CLEARANCE =
  'calc\\(max\\(env\\(safe-area-inset-top, 0px\\), 24px\\) \\+ min\\(44px, env\\(safe-area-inset-top, 0px\\) \\* 1000\\)\\)';
const IOS_STANDALONE =
  '@supports \\(-webkit-touch-callout: none\\)\\s*\\{\\s*@media \\(display-mode: standalone\\)\\s*\\{\\s*';

describe('global header clearance on legacy translucent Home Screen installs', () => {
  it('moves the padding, the black band and the hit plane together, for the iOS installed app only', () => {
    expect(css).toMatch(
      new RegExp(
        IOS_STANDALONE +
          `\\.header\\s*\\{\\s*padding-top:\\s*${CLEARANCE};\\s*\\}\\s*` +
          `\\.header::before\\s*\\{\\s*height:\\s*${CLEARANCE};\\s*\\}\\s*` +
          `\\.headerControls\\s*\\{\\s*top:\\s*${CLEARANCE};\\s*\\}`
      )
    );
  });

  it('leaves the header inside a "+" tab at zero in the same state', () => {
    expect(css).toMatch(
      new RegExp(
        IOS_STANDALONE +
          '\\.header\\.inTab\\s*\\{\\s*padding-top:\\s*0;\\s*\\}\\s*' +
          '\\.header\\.inTab::before\\s*\\{\\s*height:\\s*0;\\s*\\}\\s*' +
          '\\.header\\.inTab \\.headerControls\\s*\\{\\s*top:\\s*0;\\s*\\}'
      )
    );
  });

  it('declares the tab reset after the clearance so it wins at equal specificity', () => {
    const clearanceAt = css.search(new RegExp(IOS_STANDALONE + '\\.header\\s*\\{'));
    const tabAt = css.search(new RegExp(IOS_STANDALONE + '\\.header\\.inTab\\s*\\{'));
    expect(clearanceAt).toBeGreaterThan(-1);
    expect(tabAt).toBeGreaterThan(clearanceAt);
  });
});
