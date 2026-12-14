/**
 * A REPLAY EXITS WHEN IT HAS WRITTEN ITS OUTPUT (2026-12-11).
 *
 * scripts/horse-memory-replay.ts and scripts/audited-node-option-replay.ts
 * wrote every line, printed "done" and then idled for ever: the engine modules
 * they load keep the ChannelHub lobby interval alive (see ReplayProcessEnd.ts),
 * and neither script released it. Every job that used them carried a watchdog
 * that killed the process by hand.
 *
 * These run the real entrypoints, with no mocks, on an empty job: the smallest
 * input that still loads the whole harness and reaches the "done" line. The
 * contract is a natural exit: code 0, no signal, soon after "done". Before the
 * fix both processes were still alive when the grace period ended.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { OPTION_SWITCH_PLAIN_NAMES } from '../engine/HorseOptionSwitch.js';

const server = fileURLToPath(new URL('../../', import.meta.url));
/** How long a finished replay may take to leave after it has printed "done". */
const GRACE_AFTER_DONE_MS = 15_000;
/** Loading the engine under a busy runner is slow; this bounds the wait for "done" only. */
const LOAD_LIMIT_MS = 240_000;

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
function scratch(): string {
  const path = mkdtempSync(join(tmpdir(), 'replay-exits-'));
  directories.push(path);
  return path;
}

interface Ended {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
  sawDone: boolean;
  leftByItself: boolean;
}

function runToItsEnd(script: string, args: string[], home: string): Promise<Ended> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', script, ...args], {
      cwd: server,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: home,
        TMPDIR: home,
        LANG: 'C',
        TZ: 'UTC',
        NODE_ENV: 'test',
        EQUITY_GOVERNOR: 'off',
        SUPABASE_URL: 'https://supabase.invalid',
        SUPABASE_SERVICE_ROLE_KEY: 'cli-offline-placeholder',
      },
    });
    let stderr = '';
    let sawDone = false;
    let leftByItself = true;
    let grace: NodeJS.Timeout | null = null;
    const stop = () => {
      leftByItself = false;
      child.kill('SIGKILL');
    };
    const load = setTimeout(stop, LOAD_LIMIT_MS);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      if (!sawDone && /^done[ :]/m.test(stderr)) {
        sawDone = true;
        clearTimeout(load);
        grace = setTimeout(stop, GRACE_AFTER_DONE_MS);
      }
    });
    child.on('close', (code, signal) => {
      clearTimeout(load);
      if (grace) clearTimeout(grace);
      resolve({ code, signal, stderr, sawDone, leftByItself });
    });
  });
}

describe('a replay exits when it has written its output', () => {
  it(
    'horse-memory-replay.ts writes its output, says done and leaves by itself',
    async () => {
      const dir = scratch();
      writeFileSync(join(dir, 'job.json'), JSON.stringify({ hands: [] }));
      writeFileSync(join(dir, 'switch.json'), '[]');
      const out = join(dir, 'out.jsonl');
      const ended = await runToItsEnd(
        'scripts/horse-memory-replay.ts',
        [
          '--job',
          join(dir, 'job.json'),
          '--switch',
          join(dir, 'switch.json'),
          '--out',
          out,
          '--allow-memory-off',
        ],
        dir
      );
      expect(ended.sawDone, ended.stderr).toBe(true);
      expect(ended.leftByItself, 'still alive after "done": something holds the process open').toBe(
        true
      );
      expect(ended.signal).toBeNull();
      expect(ended.code).toBe(0);
      // The output is whole: the meta line is there and parses.
      const lines = readFileSync(out, 'utf8').trimEnd().split('\n');
      expect(JSON.parse(lines[0]!)).toHaveProperty('meta');
    },
    LOAD_LIMIT_MS + GRACE_AFTER_DONE_MS + 30_000
  );

  it(
    'audited-node-option-replay.ts writes its output, says done and leaves by itself',
    async () => {
      const dir = scratch();
      writeFileSync(join(dir, 'job.json'), JSON.stringify({ set: 'empty', hands: [] }));
      writeFileSync(join(dir, 'switch.json'), '[]');
      const out = join(dir, 'out.jsonl');
      const ended = await runToItsEnd(
        'scripts/audited-node-option-replay.ts',
        [
          '--job',
          join(dir, 'job.json'),
          '--switch',
          join(dir, 'switch.json'),
          '--out',
          out,
          '--arms',
          `on=${OPTION_SWITCH_PLAIN_NAMES[0]}`,
        ],
        dir
      );
      expect(ended.sawDone, ended.stderr).toBe(true);
      expect(ended.leftByItself, 'still alive after "done": something holds the process open').toBe(
        true
      );
      expect(ended.signal).toBeNull();
      expect(ended.code).toBe(0);
      // The output is whole: the meta line is there and parses.
      const lines = readFileSync(out, 'utf8').trimEnd().split('\n');
      expect(JSON.parse(lines[0]!)).toHaveProperty('meta');
    },
    LOAD_LIMIT_MS + GRACE_AFTER_DONE_MS + 30_000
  );
});
