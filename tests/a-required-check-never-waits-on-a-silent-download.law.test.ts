/**
 * A CHECK THAT DECIDES A MERGE NEVER WAITS ON A SILENT DOWNLOAD (2026-12-26).
 *
 * #14568 had every check green but one: its money trigger verifier asked GitHub
 * for the code, received nothing for ten minutes and was cancelled, so the check
 * was never posted and the pull request could not merge. It was the second in
 * 500 runs. git waits for ever on a silent connection unless told not to, and
 * actions/checkout retries only a fetch that ends. ci.yml has said so since
 * 2026-12-25; every other workflow that decides a merge says it too.
 *
 * The first floor, 1 byte a second, ended nothing: a server that is preparing
 * its answer sends a 5-byte "still here" packet every five seconds, exactly 1
 * byte a second, and four checkouts hung for ten minutes behind it. So real git
 * is run here, with the workflows' own floor, against a server that only ever
 * says "still here".
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const read = (file: string) => parse(readFileSync(`.github/workflows/${file}`, 'utf8'));
const checksOut = (wf: any) =>
  Object.values<any>(wf.jobs)
    .flatMap((job) => job.steps ?? [])
    .some((step) => String(step.uses ?? '').startsWith('actions/checkout@'));

// The laws check waits for every workflow that produces a required check, and
// tests/a-laws-verdict-renews-itself.law.test.ts keeps that list complete.
const laws = 'laws-on-current-main.yml';
const paths = [
  ...new Set(
    [...String(read(laws).jobs.reconcile.if).matchAll(/workflows\/([\w-]+\.yml)/g)].map((m) => m[1])
  ),
  laws,
  'migration-merge-window.yml',
];

describe('every workflow that decides a merge', () => {
  it('is on the list', () => {
    expect(paths.length).toBeGreaterThanOrEqual(8);
    expect(paths).toContain('money-trigger-recovery.yml');
  });

  it.each(paths)('%s drops a silent fetch in time to ask again', (file) => {
    const wf = read(file);
    expect(checksOut(wf)).toBe(true);
    expect(wf.env).toMatchObject({
      GIT_HTTP_LOW_SPEED_LIMIT: '1024',
      GIT_HTTP_LOW_SPEED_TIME: '120',
    });
  });
});

/** Fetches from a server that answers, then sends only keepalives. Seconds until git gives up. */
async function secondsUntilGitGivesUp(limit: string, capSeconds: number) {
  const pkt = (text: string) => (text.length + 4).toString(16).padStart(4, '0') + text;
  const sha = '1'.repeat(40);
  const server = createServer((request, response) => {
    if (request.url?.includes('info/refs')) {
      response.setHeader('content-type', 'application/x-git-upload-pack-advertisement');
      response.end(
        `${pkt('# service=git-upload-pack\n')}0000` +
          `${pkt(`${sha} HEAD\0side-band-64k ofs-delta\n`)}${pkt(`${sha} refs/heads/main\n`)}0000`
      );
      return;
    }
    request.resume();
    request.on('end', () => {
      response.setHeader('content-type', 'application/x-git-upload-pack-result');
      response.write(pkt('NAK\n'));
      // GitHub's five bytes, sent often enough to stand above a floor of 1.
      const alive = setInterval(() => response.write('0005\x01'), 200);
      response.on('close', () => clearInterval(alive));
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  const folder = mkdtempSync(join(tmpdir(), 'silent-'));
  try {
    spawnSync('git', ['init', '-q', folder]);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x.git`;
    const started = Date.now();
    const git = spawn('git', ['-C', folder, 'fetch', url, 'main'], {
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        HOME: folder,
        NO_PROXY: '*',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_HTTP_LOW_SPEED_LIMIT: limit,
        GIT_HTTP_LOW_SPEED_TIME: '3',
      },
    });
    const cap = setTimeout(() => git.kill('SIGKILL'), capSeconds * 1000);
    const signal = await new Promise((done) => git.on('close', (_code, how) => done(how)));
    clearTimeout(cap);
    return signal ? Infinity : (Date.now() - started) / 1000;
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

describe('a server that only says "still here"', () => {
  it('is given up on with the workflows’ floor, and held git for ever with the old one', async () => {
    const floor = read('ci.yml').env.GIT_HTTP_LOW_SPEED_LIMIT;
    const [now, before] = await Promise.all([
      secondsUntilGitGivesUp(floor, 40),
      secondsUntilGitGivesUp('1', 12),
    ]);
    expect(now).toBeLessThan(40);
    expect(before).toBe(Infinity);
  }, 60_000);
});
