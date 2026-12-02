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

describe('global header clearance on legacy translucent Home Screen installs', () => {
  const start = css.indexOf('@supports (-webkit-touch-callout: none)');
  const block = css.slice(start, start + 900);

  it('is scoped to the iOS installed app', () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toMatch(/@media \(display-mode: standalone\)/);
  });

  it('moves the padding, the black band and the hit plane by the same amount', () => {
    expect(block).toMatch(new RegExp(`\\.header\\s*\\{\\s*padding-top:\\s*${CLEARANCE}`));
    expect(block).toMatch(new RegExp(`\\.header::before\\s*\\{\\s*height:\\s*${CLEARANCE}`));
    expect(block).toMatch(new RegExp(`\\.headerControls\\s*\\{\\s*top:\\s*${CLEARANCE}`));
  });

  it('leaves the header inside a "+" tab at zero, after the clearance block', () => {
    const last = css.lastIndexOf('@supports (-webkit-touch-callout: none)');
    expect(last).toBeGreaterThan(start);
    const tab = css.slice(last, last + 400);
    expect(tab).toMatch(/\.header\.inTab\s*\{\s*padding-top:\s*0;/);
    expect(tab).toMatch(/\.header\.inTab::before\s*\{\s*height:\s*0;/);
    expect(tab).toMatch(/\.header\.inTab \.headerControls\s*\{\s*top:\s*0;/);
  });
});
