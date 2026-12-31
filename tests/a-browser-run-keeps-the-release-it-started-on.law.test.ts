import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  allowScriptHash,
  isArenaDocumentUrl,
  isArenaShell,
  isReleaseStampUrl,
  landingScript,
  withLandingScript,
} from './e2e/support/pinnedClientPath';
import { captureRelease, judgeDocuments, readHeld } from '../scripts/ci/pinned-client-release.mjs';
import {
  RetainedOriginMovedError,
  savedReleaseProves,
} from '../scripts/ci/client-runtime-retention.mjs';
import { collectShards } from '../scripts/ci/merge-sweep-shards.mjs';
import { recheckEnv } from '../scripts/ci/recheck-superseded-failures.mjs';

/**
 * December 30, 2026: a full browser run takes about an hour and publishes land
 * every ten to twenty minutes, so no full run could finish on the release it
 * began on. Publishes must never wait for browsers, and browsers must never be
 * moved by a publish.
 */
const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const workflow = read('.github/workflows/post-deploy-e2e.yml');
const job = (name: string, next: string) =>
  workflow.slice(workflow.indexOf(`\n  ${name}:\n`), workflow.indexOf(`\n  ${next}:\n`));
const client = job('production-e2e', 'sweep-consumer');
const shard = job('production-e2e-sweep-shard', 'live-table-e2e');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const HTML =
  '<!doctype html><html><head><title>x</title></head><body><div id="root"></div><script src="/hub/club-arena/assets/i.js"></script></body></html>';
const stamp = (sha: string) => JSON.stringify({ ca_sha: sha });
const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pin-law-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the saved release', () => {
  const origin = (stamps: string[], html = HTML) => {
    let reads = 0;
    return async (url: string) => (url.includes('index.html') ? html : stamp(stamps[reads++]));
  };

  it('is the document of the recorded release, or nothing', async () => {
    expect(await captureRelease(A, origin([A, A]))).toEqual({ html: HTML, stamp: stamp(A) });
    await expect(captureRelease(A, origin([A, B]))).rejects.toThrow('no longer serves');
    await expect(captureRelease(A, origin([B, B]))).rejects.toThrow('no longer serves');
    await expect(captureRelease(A, origin([A, A], '<html>busy</html>'))).rejects.toThrow(
      'not the arena page'
    );
  });

  it('is held only when every document came from it', () => {
    expect(judgeDocuments('pinned\npinned\n').held).toBe(true);
    expect(judgeDocuments('').held).toBe(false);
    expect(judgeDocuments('pinned\nunpinned /hub/club-arena/cashier\n').held).toBe(false);
  });

  it('refuses another release or a changed document', () => {
    const dir = temp();
    const html = createHash('sha256').update(HTML).digest('hex');
    writeFileSync(join(dir, 'index.html'), HTML);
    writeFileSync(join(dir, 'build-info.json'), stamp(A));
    writeFileSync(join(dir, 'pin.json'), JSON.stringify({ sha: A, html }));
    writeFileSync(join(dir, 'documents.log'), 'pinned\n');
    expect(readHeld(dir, A).held).toBe(true);
    expect(() => readHeld(dir, B)).toThrow('not for');
    writeFileSync(join(dir, 'index.html'), `${HTML} `);
    expect(() => readHeld(dir, A)).toThrow('changed');
  });
});

describe('what the browsers are answered', () => {
  const base = 'https://smarter.poker/hub/club-arena';
  it.each([
    base,
    `${base}/`,
    `${base}/cashier`,
    `${base}/clubs/shark.club/tables`,
    `${base}/index.html`,
  ])('%s is the saved document', (url) => expect(isArenaDocumentUrl(url)).toBe(true));
  it.each([
    `${base}/assets/index-Bx91kQ2a.js`,
    `${base}/sw-bus.js`,
    `${base}/build-info.json`,
    'https://smarter.poker/hub/training',
    'https://smarter.poker/hub/club-arena-archive',
    'https://smarter.poker/api/club-arena/tables',
    'https://engine.smarter.poker/health',
  ])('%s is never answered with it', (url) => expect(isArenaDocumentUrl(url)).toBe(false));

  it('names its own release at both public addresses', () => {
    expect(isReleaseStampUrl(`${base}/build-info.json?cb=1`)).toBe(true);
    expect(isReleaseStampUrl('https://ca-static.smarter.poker/build-info.json')).toBe(true);
    expect(isReleaseStampUrl('https://engine.smarter.poker/build-info.json')).toBe(false);
  });

  it('never replaces a gate or an error page', () => {
    expect(isArenaShell(HTML)).toBe(true);
    expect(isArenaShell('<html><body>Not available in your region</body></html>')).toBe(false);
  });

  it('lands a redirect on its target without an unpinned second request', () => {
    // The first probe of this change found /lobby -> /hub/club-arena escaping.
    const script = landingScript(`${base}?from=lobby`);
    expect(script).toBe(
      `history.replaceState(history.state,'',"/hub/club-arena?from=lobby"+location.hash);`
    );
    expect(landingScript(`${base}#x</script>`)).not.toContain('</script>');
    expect(withLandingScript(HTML, script)).toContain(`<head><script>${script}</script><title>`);
    expect(allowScriptHash("default-src 'self'; script-src 'self' https://a.b", 'H=')).toBe(
      "default-src 'self'; script-src 'sha256-H=' 'self' https://a.b"
    );
  });
});

describe('the certificate', () => {
  it('needs every shard on the saved release', () => {
    const files = (held: unknown): Record<string, string> => ({
      '1/shard.json': JSON.stringify({ shard: '1', of: 1, live_sha: A, rc: 0, pin_held: held }),
      '1/sweep.json': JSON.stringify({ stats: { expected: 1 }, suites: [] }),
    });
    const collect = (held: unknown) =>
      collectShards('/s', A, ['1'], (path: string) => {
        const text = files(held)[path.replace('/s/', '')];
        if (text === undefined) throw new Error('missing');
        return text;
      });
    expect(collect(true).pinNotHeld).toEqual([]);
    for (const held of [false, undefined, 'true']) expect(collect(held).pinNotHeld).toHaveLength(1);
  });

  it('rechecks a failure on the release production serves now, not the saved one', () => {
    expect(recheckEnv({ CA_PINNED_CLIENT_RELEASE: '/x', LIVE_SHA: A }, B)).toEqual({ LIVE_SHA: B });
  });

  it('a shard that gets its machine after the next publish still proves the release it holds', () => {
    // Shard 3 of run 52905285445 held e99490ad and was refused because production had moved on.
    const receipt = {
      runtimeSha: A,
      buildInfoSHA256: createHash('sha256').update(stamp(A)).digest('hex'),
    };
    const moved = (...shas: string[]) =>
      new RetainedOriginMovedError(
        'moved',
        shas.map((caSha) => ({ caSha }))
      );
    const forward = (from: string, to: string) => from === A && to === B;
    expect(savedReleaseProves(moved(B, B), receipt, stamp(A), forward)).toBe(B);
    expect(savedReleaseProves(moved(B, B), receipt, stamp(A), () => false)).toBeNull();
    expect(savedReleaseProves(moved(B, A), receipt, stamp(A), forward)).toBeNull();
    expect(savedReleaseProves(moved(A, A), receipt, stamp(A), () => true)).toBeNull();
    expect(savedReleaseProves(moved(B, B), receipt, `${stamp(A)} `, forward)).toBeNull();
    expect(savedReleaseProves(new Error('unreadable'), receipt, stamp(A), forward)).toBeNull();
    const tool = read('scripts/ci/client-runtime-retention.mjs');
    const harness = tool.slice(tool.indexOf("command === 'harness'"));
    expect(harness).toContain('if (saved) await requireCurrentOrSaved(receipt, saved);');
    for (const lane of [client, shard])
      expect(lane.indexOf('CA_PINNED_CLIENT_RELEASE=')).toBeLessThan(
        lane.indexOf('client-runtime-retention.mjs harness')
      );
  });

  it('starts every suite on the saved release, so no publish can move one of them', () => {
    // The new-player iPhone suite was the one start without it (2026-12-31):
    // a publish in the run's first minutes left 916 green cases uncertified.
    const starts = workflow
      .replace(/\\\n\s*/g, '')
      .split('\n')
      .filter((line) => line.includes('recheck-superseded-failures.mjs --start'));
    expect(starts.length).toBeGreaterThanOrEqual(3);
    for (const start of starts)
      expect(start).toContain(
        '${CA_PINNED_CLIENT_RELEASE:+--build-info "$CA_PINNED_CLIENT_RELEASE/build-info.json"} -- '
      );
  });

  it('is written across a publish only for a run that stayed on its release', () => {
    const window = client.slice(client.indexOf('id: release_window'));
    const advanced = window.slice(
      window.indexOf('            3)\n'),
      window.indexOf('            *)\n')
    );
    const held = advanced.indexOf('pinned-client-release.mjs held');
    expect(held).toBeGreaterThan(0);
    expect(advanced.indexOf('! -s e2e-report/superseded-non-verdicts.txt')).toBeLessThan(held);
    expect(advanced.indexOf('! -s e2e-report/pin-not-held.txt')).toBeLessThan(held);
    expect(held).toBeLessThan(advanced.indexOf("'certified=true'"));
    expect(advanced.indexOf("'certified=true'")).toBeLessThan(
      advanced.indexOf("'superseded=true'")
    );
  });

  it('starts every browser job on one saved release', () => {
    expect(read('playwright.config.ts')).toContain('installPinnedClientRelease(baseURL)');
    expect(client.indexOf('pinned-client-release.mjs capture')).toBeLessThan(
      client.indexOf('id: align')
    );
    expect(client).toContain('name: pinned-client-release-attempt-${{ github.run_attempt }}');
    expect(shard.indexOf('receive-pinned-client-release.sh')).toBeLessThan(
      shard.indexOf('id: live')
    );
    expect(shard).toContain('< "$CA_PINNED_CLIENT_RELEASE/build-info.json"');
    expect(shard).toContain('"pin_held":%s');
  });
});
