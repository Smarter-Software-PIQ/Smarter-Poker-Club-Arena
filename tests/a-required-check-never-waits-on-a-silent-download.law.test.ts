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
 * TWO GUARDS, BECAUSE ONE IS NOT ENOUGH. git drops a transfer under 1,024 bytes
 * a second. The first floor, 1 byte, ended nothing: a server preparing its answer
 * sends a 5-byte "still here" packet every five seconds, exactly 1 byte a second.
 * And git has no limit at all while it is still CONNECTING: the World Hub change
 * that set the new floor hung for five minutes behind it on its own first run. So
 * every checkout has three minutes, and the next step asks again. Real git is run
 * here for both.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { type Socket, createServer as createTcpServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { isCheckout, isSecondTryOf } from './support/checkoutTwice';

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
  // What installs a merged database change, and what proves a release live (2026-12-26).
  'apply-merged-migration.yml',
  'dispatch-merged-migrations.yml',
  'post-deploy-e2e.yml',
];
// Not a merge check, but a hung download here costs a three-hour cutover: four
// "Qualify exact engine" jobs hung for 24 to 28 minutes on 2026-12-25 and 26.
const RELEASE = [
  'stage-engine-release.yml',
  'auto-deploy-hetzner.yml',
  'backup-engine.yml',
  'engine-release-prequalification.yml',
];
paths.push(...RELEASE);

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

describe('a checkout that did not finish is asked for again', () => {
  it.each(paths)('in every job of %s', (file) => {
    let found = 0;
    for (const [key, job] of Object.entries<any>(read(file).jobs)) {
      const steps = job.steps ?? [];
      if (file === 'migration-merge-window.yml' && key === 'watch') {
        // Run 52382154144 lost both attempts to one unfinished checkout.
        // Prove the distinct destinations and bind every reader to the winner
        // before comparing all remaining checkout inputs for exact equality.
        expect(steps[0].with.path).toBe('primary');
        expect(steps[1].with.path).toBe('fresh');
        expect(steps[0].with['sparse-checkout'].trim().split('\n')).toEqual([
          '/scripts/ci/*.mjs',
          // A script here imports money-functions.json; without it the watch failed 59 times.
          '/scripts/ci/*.json',
          '/server/src/maintenance/maintenanceSchedulePolicy.json',
          '/package-lock.json',
        ]);
        const readers = steps.filter((step: any) => step.run);
        expect(readers.length).toBeGreaterThanOrEqual(4);
        for (const reader of readers) {
          expect(reader['working-directory']).toBe(
            "${{ steps.source.outcome == 'success' && 'primary' || 'fresh' }}"
          );
        }
        delete steps[0].with.path;
        delete steps[1].with.path;
      }
      steps.forEach((step: any, i: number) => {
        if (!isCheckout(step) || isSecondTryOf(steps[i - 1], step)) return;
        // cycle-look-back: reports only, may not hold its run open, and the next run looks again.
        if (job['continue-on-error'] === true && job['timeout-minutes'] <= 4) return;
        // Optional by design, answered by the step after it: only its limit matters.
        if (RELEASE.includes(file) && step['continue-on-error'] && !step.id) {
          expect(step['timeout-minutes'], key).toBeLessThanOrEqual(4);
          return;
        }
        found += 1;
        expect(isSecondTryOf(step, steps[i + 1]), `${key} has no second try`).toBe(true);
        // Three and five minutes must fit, with time left for the work.
        if (typeof job['timeout-minutes'] === 'number')
          expect(job['timeout-minutes'], key).toBeGreaterThan(11);
      });
    }
    expect(found).toBeGreaterThan(0);
  });

  // Run 51983736116, 2026-12-26 11:41 AM Central: the plan job had three minutes in
  // all, its one download hung, and an engine candidate lost its turn on the host.
  it('and in the Backup Engine, whose lost turn can cost an engine cycle', () => {
    const { plan, refresh, certify } = read('backup-engine.yml').jobs;
    for (const [key, job] of Object.entries<any>({ plan, refresh, certify })) {
      const steps = job.steps;
      const pairs = steps.filter((step: any, i: number) => isSecondTryOf(step, steps[i + 1]));
      expect(pairs, key).toHaveLength(1);
      const alone = steps.filter(
        (step: any, i: number) =>
          isCheckout(step) && !pairs.includes(step) && !isSecondTryOf(steps[i - 1], step)
      );
      // The post-seal history read alone falls back without the code, so it only needs a limit.
      expect(alone, key).toHaveLength(key === 'plan' ? 1 : 0);
      for (const step of alone) {
        expect(step['continue-on-error']).toBe(true);
        expect(step['timeout-minutes']).toBe(3);
      }
      expect(job['timeout-minutes'], key).toBeGreaterThan(alone.length * 3 + 8);
    }
  });

  it('because git alone waits on a connection that is never answered', async () => {
    const open = new Set<Socket>();
    const silent = createTcpServer((socket) => open.add(socket.on('error', () => {})));
    await new Promise<void>((ready) => silent.listen(0, '127.0.0.1', ready));
    const folder = mkdtempSync(join(tmpdir(), 'silent-'));
    try {
      spawnSync('git', ['init', '-q', folder]);
      const url = `https://127.0.0.1:${(silent.address() as AddressInfo).port}/x.git`;
      const git = spawn('git', ['-C', folder, 'fetch', url, 'main'], {
        stdio: 'ignore',
        env: {
          PATH: process.env.PATH,
          HOME: folder,
          NO_PROXY: '*',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0',
          GIT_HTTP_LOW_SPEED_LIMIT: '1024',
          GIT_HTTP_LOW_SPEED_TIME: '3',
        },
      });
      const cap = setTimeout(() => git.kill('SIGKILL'), 12_000);
      const how = await new Promise((done) => git.on('close', (_code, signal) => done(signal)));
      clearTimeout(cap);
      expect(how, 'git now ends this by itself').toBe('SIGKILL');
    } finally {
      // git's own helper outlives it until the connection ends.
      for (const socket of open) socket.destroy();
      silent.close();
      rmSync(folder, { recursive: true, force: true });
    }
  }, 40_000);
});
