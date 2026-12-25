/**
 * LAW: THE OFFLINE PAGE RUNS UNDER THE HUB'S ENFORCED SCRIPT POLICY (2026-12-10)
 *
 * Club Arena is served on smarter.poker, so the World Hub's
 * Content-Security-Policy is its policy. On 2026-12-10 that policy started
 * ENFORCING script-src (hashes, no 'unsafe-inline') and script-src-attr
 * 'none'. public/offline.html carried an onclick="..." Try Again button and an
 * unhashed inline script that reloads when the connection returns: under the
 * enforced policy neither would run, and the offline page would be a dead end.
 *
 * The page is served from the service worker's cache when the network is
 * gone (public/sw-bus.js), so it cannot fetch a script file. It keeps ONE
 * inline script with a constant text, and the World Hub lists its sha256
 * (next.config.js CLUB_ARENA_INLINE_SCRIPT_HASHES). Change both together.
 *
 * THE PINS
 *   1. No inline on*= handler attribute anywhere in public/*.html.
 *   2. offline.html has exactly one inline executable script, and its sha256
 *      is the value the World Hub lists.
 *   3. That script still wires Try Again and reloads on `online`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const PUBLIC = join(ROOT, 'public');
const OFFLINE = readFileSync(join(PUBLIC, 'offline.html'), 'utf8');

// The value World Hub next.config.js CLUB_ARENA_INLINE_SCRIPT_HASHES lists.
const HUB_LISTED_HASH = 'sha256-boqdFadUASOoZjk1Gyl/98XrQuorAzWmCWbriClh6pw=';

function inlineScripts(html: string): string[] {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
    .filter(([, attrs, body]) => !/\bsrc=/.test(attrs) && !/type="application\/(ld\+)?json"/.test(attrs) && body.trim())
    .map(([, , body]) => body);
}

function withoutComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

describe('the offline page runs under the hub CSP', () => {
  it('1. no public HTML page carries an inline event handler attribute', () => {
    const offenders: string[] = [];
    for (const name of readdirSync(PUBLIC)) {
      if (!/\.html?$/.test(name)) continue;
      const html = withoutComments(readFileSync(join(PUBLIC, name), 'utf8'));
      for (const m of html.matchAll(/<[a-zA-Z][^>]*\son[a-z]{3,20}\s*=/g)) offenders.push(`${name}: ${m[0].slice(0, 80)}`);
    }
    expect(offenders).toEqual([]);
  });

  it('2. offline.html keeps one inline script, the one the hub lists by hash', () => {
    const scripts = inlineScripts(withoutComments(OFFLINE));
    expect(scripts).toHaveLength(1);
    const hash = `sha256-${createHash('sha256').update(scripts[0], 'utf8').digest('base64')}`;
    expect(hash).toBe(HUB_LISTED_HASH);
  });

  it('3. the script wires Try Again and reloads when the connection returns', () => {
    const [script] = inlineScripts(withoutComments(OFFLINE));
    expect(OFFLINE).toMatch(/<button class="retry-btn" id="offline-retry" type="button">/);
    expect(script).toContain("document.getElementById('offline-retry')");
    expect(script).toMatch(/addEventListener\('click',function\(\)\{window\.location\.reload\(\);\}\)/);
    expect(script).toMatch(/window\.addEventListener\('online',function\(\)\{window\.location\.reload\(\);\}\)/);
  });
});
