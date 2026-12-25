/**
 * LAW: CLUB ARENA'S HTML CARRIES NO INLINE EXECUTABLE SCRIPT (2026-12-10)
 *
 * Club Arena is served on smarter.poker under the World Hub's
 * Content-Security-Policy, and that policy is moving script-src off
 * 'unsafe-inline' (OWASP ZAP medium, 2026-12-08). index.html carried one
 * inline <script> (the self-healing boot check) and two inline onclick
 * handlers inside it. Under a policy without 'unsafe-inline' the check would
 * never run, so it is a classic file from our own origin instead, and its
 * buttons get their handlers from addEventListener.
 *
 * THE PINS
 *   1. index.html has no <script> without src other than JSON-LD, and no
 *      inline on*= handler attribute.
 *   2. It loads public/boot-self-heal.js as a classic (non-module) script
 *      under the build's base, after main.tsx's tag, exactly where the inline
 *      copy ran.
 *   3. The file still does what the inline copy did, and writes no inline
 *      handler into the page it builds.
 *   4. The async Google Fonts sheet (media=print swap) is switched to all
 *      media by the file, not by an onload="..." attribute that the policy
 *      would never run.
 *   5. The one inline script the published HTML keeps (the prerendered
 *      landing swap, which must run before first paint) has a constant text
 *      whose sha256 is the one the World Hub's policy lists
 *      (next.config.js CLUB_ARENA_INLINE_SCRIPT_HASHES). Change both together.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PRERENDER_LANDING_SCRIPT } from '../scripts/prerender-public-routes.mjs';

const ROOT = join(__dirname, '..');
const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
const boot = readFileSync(join(ROOT, 'public', 'boot-self-heal.js'), 'utf8');

describe('index.html carries no inline executable script', () => {
  it('every <script> either has a src or is JSON-LD', () => {
    const tags = html.match(/<script\b[^>]*>/gi) || [];
    const inline = tags.filter((t) => !/\bsrc=/.test(t) && !/application\/(ld\+)?json/.test(t));
    expect(inline).toEqual([]);
  });

  it('no inline event-handler attribute anywhere in the document or the boot file', () => {
    expect(html).not.toMatch(/<[a-z]+[^>]*\son[a-z]+\s*=\s*["']/i);
    const bootCode = boot.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(bootCode).not.toMatch(/\son[a-z]+=\\?["']/i);
  });

  it('the async font sheet is switched by the boot file, not an onload attribute', () => {
    const link = html.match(/<link[^>]*fonts\.googleapis\.com\/css2[^>]*>/)?.[0] ?? '';
    expect(link).toContain('media="print"');
    expect(link).toContain('id="ca-font-sheet"');
    expect(link).not.toMatch(/onload/i);
  });

  it('the boot check is loaded as a classic script under the base, after main.tsx', () => {
    const tag = '<script src="%BASE_URL%boot-self-heal.js"></script>';
    expect(html).toContain(tag);
    expect(html.indexOf(tag)).toBeGreaterThan(html.indexOf('src="/src/main.tsx"'));
    expect(html).not.toMatch(/boot-self-heal\.js"[^>]*type="module"/);
  });

  it('the boot check still recovers, stands down for a booting app, and names the native class', () => {
    for (const needle of [
      'var CHECK_DELAY = 10000;',
      '__CLUB_ARENA_BOOTING__',
      "var RETRY_KEY = '__club_arena_recovery';",
      "if (NATIVE) document.documentElement.classList.add('ca-native');",
      "document.getElementById('ca-boot-retry')",
      "addEventListener('click'",
      "document.getElementById('ca-font-sheet')",
      "fontSheet.media = 'all';",
    ]) {
      expect(boot).toContain(needle);
    }
    expect(() => new Function(boot)).not.toThrow();
  });

  it('the prerendered landing script is the one the World Hub policy lists by hash', () => {
    const hash = createHash('sha256').update(PRERENDER_LANDING_SCRIPT, 'utf8').digest('base64');
    // Also listed in Smarter-Poker-World-Hub next.config.js, CLUB_ARENA_INLINE_SCRIPT_HASHES.
    expect(`'sha256-${hash}'`).toBe("'sha256-CexrmmWx3oXJRvMLGAi14b+Cj4mQEr+J9hFhs98BOVk='");
    const prerender = readFileSync(join(ROOT, 'scripts', 'prerender-public-routes.mjs'), 'utf8');
    const inlineInBuild = prerender.match(/<script>(?!\$\{PRERENDER_LANDING_SCRIPT\})/g) || [];
    expect(inlineInBuild).toEqual([]);
  });
});
