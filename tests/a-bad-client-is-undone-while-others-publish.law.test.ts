/**
 * A BAD CLIENT IS UNDONE WHILE OTHERS PUBLISH (2026-12-30).
 *
 * The undo of December 25 was proved on a quiet origin. With a merge every few minutes it meets another
 * publication, and two things went wrong on paper: GitHub kept one waiting job for the production lock, so the
 * next publication would replace a waiting undo, and "the newest older client" was read after the wait, so it was
 * the very client players were locked out of. This drill runs the real choice and the real origin script on a
 * throwaway origin with a local web server, with a publication in between, and times it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { candidates, choose, readRequest } from '../scripts/ci/client-undo.mjs';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const [GOOD, BAD, LATER] = ['a', 'b', 'c'].map((c) => c.repeat(40));
const TERMS = '2026-12-23-18f2aacce0a36ac0';
const built = (hour: number) => `2026-12-30T${String(hour).padStart(2, '0')}:00:00Z`;

describe('which client goes back when another publication went out first', () => {
  const release = (sha: string, hour: number) => ({ sha, built_at: built(hour) });
  const releases = [release(LATER, 12), release(BAD, 11), release(GOOD, 9)];
  const older = (current: string, to: string, bad?: string) =>
    candidates({ current, releases }, to, bad).older.map((r: { sha: string }) => r.sha);

  it('goes back past the client the undo is about, and past the one published since', () => {
    expect(older(LATER, 'last-good', BAD)).toEqual([GOOD]);
    expect(older(BAD, 'last-good', BAD)).toEqual([GOOD]);
    // A client named by the operator is still theirs to choose.
    expect(older(LATER, BAD, BAD)).toEqual([BAD]);
  });

  it('does not go back twice, and says so when it cannot tell', () => {
    expect(() => older(GOOD, 'last-good', BAD)).toThrow('already have an older client');
    expect(() => older(LATER, 'last-good', 'd'.repeat(40))).toThrow('no longer holds');
  });

  it('the command names the client players have, and the request is read strictly', () => {
    const ask = {
      undo_to: 'last-good',
      undo_by: 'Lane',
      undo_reason: 'A blank page',
      undo_mode: 'apply',
    };
    expect(readRequest(ask).from).toBeNull();
    expect(readRequest({ ...ask, undo_from: BAD }).from).toBe(BAD);
    for (const undo_from of ['', 'abc', 7])
      expect(() => readRequest({ ...ask, undo_from })).toThrow();
    expect(read('scripts/ops/undo-client.sh')).toContain('{undo_from:$from}');
  });
});

it('a waiting undo keeps its place behind the lock, whoever comes next', () => {
  const lock = (file: string) =>
    parse(read(`.github/workflows/${file}`)).jobs.production.concurrency;
  for (const file of ['publish-club-arena.yml', 'publish-club-arena-client.yml'])
    expect(lock(file), file).toEqual({
      group: 'publish-club-arena-production',
      'cancel-in-progress': false,
      queue: 'max',
    });
});

const linux =
  process.platform === 'linux' &&
  ['flock', 'sha256sum', 'python3'].every((t) => spawnSync('which', [t]).status === 0);
describe.skipIf(!linux)('the drill', () => {
  const FILES = 2500; // what a release holds
  let origin: string;
  let url: string;
  const server = createServer((request, response) => {
    try {
      response.end(
        readFileSync(join(origin, 'current', new URL(request.url!, 'http://x').pathname))
      );
    } catch {
      response.writeHead(404).end();
    }
  });
  const publish = (sha: string, hour: number) => {
    const dir = join(origin, 'releases', sha);
    const files: Record<string, string> = {
      'index.html': sha,
      'fonts/fonts.css': 'x',
      'build-info.json': JSON.stringify({ ca_sha: sha, built_at: built(hour) }),
      [`assets/legalDates-${sha.slice(0, 8)}.js`]: `const t="${TERMS}"`,
      [`assets/app-${sha.slice(0, 8)}.js`]: Array.from(
        { length: 25 },
        (_, i) => `a.rpc("fn_call_${i}")`
      ).join(),
    };
    for (let i = 0; i < FILES; i += 1) files[`assets/art-${i}.js`] = `${i}`.repeat(2000);
    for (const d of ['assets', 'fonts']) mkdirSync(join(dir, d), { recursive: true });
    for (const [name, body] of Object.entries(files)) {
      writeFileSync(join(dir, name), body);
      if (name.startsWith('assets/')) writeFileSync(join(origin, 'pool', name), body);
    }
    const seal = Object.entries(files)
      .map(([name, body]) => [`./${name}`, createHash('sha256').update(body).digest('hex')])
      .sort(([a], [b]) => (a < b ? -1 : 1));
    writeFileSync(
      join(dir, '.release-manifest.sha256'),
      seal.map(([name, digest]) => `${digest}  ${name}\n`).join('')
    );
    symlinkSync(dir, join(origin, 'next'));
    renameSync(join(origin, 'next'), join(origin, 'current'));
  };
  const onOrigin = (...args: string[]) =>
    new Promise<string>((done, fail) => {
      const child = spawn('bash', ['-s', '--', args[0], origin, ...args.slice(1)], {
        env: { ...process.env, CLIENT_UNDO_TEST_ROOT: origin },
      });
      let [out, err] = ['', ''];
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => (code === 0 ? done(out.trim()) : fail(new Error(err))));
      child.stdin.end(read('.github/scripts/client-undo-origin.sh'));
    });
  // node:http, as the suite's own fetch is a browser's.
  const served = () =>
    new Promise<string>((done, fail) => {
      get(`${url}/build-info.json`, async (response) => {
        let body = '';
        for await (const part of response) body += part;
        done(JSON.parse(body).ca_sha);
      }).on('error', fail);
    });

  beforeAll(async () => {
    origin = mkdtempSync(join(tmpdir(), 'undo-drill-'));
    for (const d of ['incoming', 'releases', 'pool/assets', 'pool/fonts'])
      mkdirSync(join(origin, d), { recursive: true });
    publish(GOOD, 9);
    publish(BAD, 11);
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);
  afterAll(() => {
    server.close();
    rmSync(origin, { recursive: true, force: true });
  });

  it('players are back on the good client, not the bad one, within a minute', async () => {
    const asked = await served();
    expect(asked).toBe(BAD);
    publish(LATER, 12); // what the undo waited for
    const start = performance.now();
    const inspected = JSON.parse(await onOrigin('inspect'));
    const database = {
      query: async (sql: string) => {
        if (sql.includes('fn_ca_accept_terms_revision'))
          throw Object.assign(
            new Error('cannot execute SELECT FOR NO KEY UPDATE in a read-only transaction'),
            {
              code: '25006',
            }
          );
        return { rows: [] };
      },
    };
    const decision = await choose(database, inspected, 'last-good', asked);
    expect(decision).toMatchObject({ from: LATER, to: GOOD });
    const move = ['activate', GOOD, LATER, 'undo.7.1'];
    expect(await onOrigin(...move, 'rehearse')).toBe('rehearsed');
    expect(await served(), 'a rehearsal moves nobody').toBe(LATER);
    expect(await onOrigin(...move, 'apply')).toBe('undone');
    expect(await served()).toBe(GOOD);
    const seconds = (performance.now() - start) / 1000;
    console.log(`drill: ${FILES} files a release, back in ${seconds.toFixed(1)} s`);
    expect(seconds).toBeLessThan(60);
  }, 90_000);
});
