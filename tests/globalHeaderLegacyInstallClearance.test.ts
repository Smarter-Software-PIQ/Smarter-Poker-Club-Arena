/**
 * LEGACY HOME SCREEN INSTALLS KEEP THE GLOBAL HEADER SHARP, AND THE WORDMARK
 * SITS ON THE CENTRE LINE (2026-12-02)
 *
 * Dan's iPhone screenshots: the top chrome rail of the global header was soft
 * in the Home Screen app. Root cause: an installed icon keeps the status-bar
 * presentation it was added with. Icons added while the site declared
 * black-translucent run the page beneath the status bar, and there iOS 26+
 * draws its scroll-edge blur about 40pt past the status bar whatever the page
 * paints (https://github.com/rexdotsh/ios-pwa-top-blur).
 *
 * Only in that state (iOS standalone, safe-area-inset-top above 0) the black
 * band and the padding grow together by 32px. With inset 0 the min() term is
 * 0, so icons added without the key, Safari, desktop and the native shell are
 * unchanged.
 *
 * Same day: "Smarter.Poker should be directly in the middle" with larger left
 * controls. Identical side tracks centre the wordmark; their shared minimum
 * keeps every action button at its touch-target width at narrow widths.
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
  'calc\\(\\s*max\\(env\\(safe-area-inset-top, 0px\\), 24px\\) \\+ min\\(32px, env\\(safe-area-inset-top, 0px\\) \\* 1000\\)\\s*\\)';
const IOS_STANDALONE =
  '@supports \\(-webkit-touch-callout: none\\)\\s*\\{\\s*@media \\(display-mode: standalone\\)\\s*\\{\\s*';

describe('global header clearance on legacy translucent Home Screen installs', () => {
  it('moves the padding and the black band together, for the iOS installed app only', () => {
    expect(css).toMatch(
      new RegExp(
        IOS_STANDALONE +
          `\\.header\\s*\\{\\s*padding-top:\\s*${CLEARANCE};\\s*\\}\\s*` +
          `\\.header::before\\s*\\{\\s*height:\\s*${CLEARANCE};\\s*\\}`
      )
    );
  });

  it('keeps the clearance for every mounted GlobalHeader, including hoisted page tabs', () => {
    // Dan 2026-12-15: GlobalHeader is hoisted to viewport y = 0 above the
    // ticker and action bar on MultiTablePage page tabs too, so no `.header.inTab`
    // override may strip the safe-area / legacy Home Screen clearance.
    expect(css).not.toContain('.header.inTab');
  });
});

describe('the wordmark track is centred', () => {
  it('gives the frame identical side tracks that never shrink below their touch targets', () => {
    const tracks = [
      ...css.matchAll(
        /grid-template-columns:\s*(minmax\(calc\(var\(--ca-header-action-count\) \* (\d+)px \+ \d+px\), 100fr\))\s*minmax\(0, \d+fr\)\s*(minmax\([^;]+\));/g
      ),
    ];
    expect(tracks).toHaveLength(2);
    for (const [, left, , right] of tracks) expect(left).toBe(right);
    expect(tracks.map((track) => track[2])).toEqual(['44', '24']);
  });
});
