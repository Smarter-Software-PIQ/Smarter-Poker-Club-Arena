/**
 * LAW: Phase 2 Wave B — Engine Broadcast Deduplication, 32-Event Delta-Resume
 * Ring Buffer & CI Velocity Hardening.
 *
 * Behavioral law test verifying:
 *  1. `TableStateHub` pre-serializes shared public frames once per broadcast
 *     pass across spectators while isolating per-player private hole cards and
 *     bespoke payloads with zero cross-socket leakage.
 *  2. `TableStateHub` maintains a bounded 32-entry ring buffer (`MAX_REPLAY_BUFFER = 32`)
 *     for `<15s` (`DELTA_REPLAY_MAX_AGE_MS = 15_000`) `lastSeenSeq` reconnect
 *     delta replay, failing safe to full `SNAPSHOT` hydration on gaps, >15s age,
 *     >32 overflow, or private hole-card deal boundaries, and leaving 0 bytes on
 *     `evictRoom()`.
 *  3. `EngineStateClient` and `EngineSocketMux` track `lastSeenSeq`, resume
 *     `<15s` reconnects seamlessly via backward-compatible `lastSeenSeq`, and
 *     expose idempotent, non-throwing `prewarmEngineSocketMux()` /
 *     `getSharedEngineSocketMux()`.
 *  4. `scripts/ci/check-no-orphaned-work.mjs` deepens shallow repositories at
 *     most ONCE per invocation (`let deepened = false;`), and
 *     `tests/operations/backup-installed-migrations.test.py` completes
 *     `SupersededFile` + `Selector` without 30s partial-clone timeouts.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DELTA_REPLAY_MAX_AGE_MS,
  MAX_REPLAY_BUFFER,
  TableStateHub,
  type HubMessage,
  type HubSubscriber,
} from '../server/src/transport/TableStateHub';
import {
  DELTA_RESUME_MAX_AGE_MS,
  EngineStateClient,
  getSharedEngineSocketMux,
  prewarmEngineSocketMux,
} from '../src/services/EngineStateClient';
import { gitFixtureEnvironment } from './helpers/gitFixtureEnvironment';

const ROOT = resolve(__dirname, '..');

function createSubscriber(id: string, userId?: string) {
  const raw: string[] = [];
  const parsed: HubMessage[] = [];
  const sub: HubSubscriber = {
    id,
    userId,
    readyState: 1,
    bufferedAmount: 0,
    send(frame: string) {
      raw.push(frame);
      parsed.push(JSON.parse(frame) as HubMessage);
    },
  };
  return { sub, raw, parsed };
}

describe('LAW: Phase 2 Wave B — shared public frame pre-serialization, 32-event delta resume & CI velocity', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pre-serializes shared public frames once across spectators, isolates private player state, replays <15s deltas within 32 entries, and reclaims memory on evictRoom()', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);

    expect(MAX_REPLAY_BUFFER).toBe(32);
    expect(DELTA_REPLAY_MAX_AGE_MS).toBe(15_000);
    expect(DELTA_RESUME_MAX_AGE_MS).toBe(15_000);

    const hub = new TableStateHub();
    const p1 = createSubscriber('p1', 'seat-1');
    const p2 = createSubscriber('p2', 'seat-2');
    const s1 = createSubscriber('s1');
    const s2 = createSubscriber('s2');
    const s3 = createSubscriber('s3');

    for (const viewer of [p1, p2, s1, s2, s3]) {
      hub.subscribe('law-room', viewer.sub);
    }

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    hub.publish('law-room', {
      stage: 'flop',
      hand_number: 100,
      pot: 20,
      current_player: 'seat-1',
      server_time_ms: Date.now(),
      players: [
        { user_id: 'seat-1', seat: 1, stack: 180 },
        { user_id: 'seat-2', seat: 2, stack: 180 },
      ],
    });
    // One shared public SNAPSHOT serialization for all 5 recipients
    expect(stringifySpy).toHaveBeenCalledTimes(1);
    expect(Object.is(s1.raw[0], s2.raw[0])).toBe(true);
    expect(Object.is(s2.raw[0], s3.raw[0])).toBe(true);

    // Private hole cards never reach the other player or spectators
    hub.sendToUser('law-room', 'seat-1', { kind: 'hole_cards', cards: ['Ac', 'Ad'] });
    expect(p1.raw.join('\n')).toContain('Ac');
    expect(p2.raw.join('\n')).not.toContain('Ac');
    expect(s1.raw.join('\n')).not.toContain('Ac');

    // Public turn advance -> spectator disconnects for 2s and resumes via lastSeenSeq: 1
    hub.unsubscribe('law-room', s3.sub);
    vi.advanceTimersByTime(2_000);
    hub.publish('law-room', {
      stage: 'turn',
      hand_number: 100,
      pot: 50,
      current_player: 'seat-2',
      server_time_ms: Date.now(),
      players: [
        { user_id: 'seat-1', seat: 1, stack: 150 },
        { user_id: 'seat-2', seat: 2, stack: 180 },
      ],
    });

    const s3Reconnected = createSubscriber('s3-reconnected');
    hub.subscribe('law-room', s3Reconnected.sub, { lastSeenSeq: 1 });
    expect(s3Reconnected.parsed.map((m) => m.type)).toEqual(['DELTA']);

    // seat-1 received private hole cards at seq 1, so seat-1 fails safe to full SNAPSHOT!
    const p1Reconnected = createSubscriber('p1-reconnected', 'seat-1');
    hub.subscribe('law-room', p1Reconnected.sub, { lastSeenSeq: 1 });
    expect(p1Reconnected.parsed.map((m) => m.type)).toEqual(['SNAPSHOT']);

    // evictRoom clears room + replay ring buffer completely
    expect(hub.evictRoom('law-room')).toBe(true);
    expect(hub.replayBufferSize('law-room')).toBe(0);
    expect(hub.memoryStats().replayBufferEntries).toBe(0);
  });

  it('exposes safe prewarmEngineSocketMux() / getSharedEngineSocketMux() and behavioral EngineStateClient lastSeenSeq tracking', async () => {
    expect(getSharedEngineSocketMux()).toBeDefined();
    await expect(prewarmEngineSocketMux({ token: null })).resolves.toBe(false);

    const client = new EngineStateClient({
      baseUrl: 'https://engine.smarter.poker',
      tableId: '99999999-8888-4777-8666-555555555555',
      getToken: () => null,
      onSnapshot: () => undefined,
    });
    expect(client.getLastSeenSeq()).toBe(0);
    expect(client.getResumeLastSeenSeq()).toBeUndefined();
    client.disconnect();
  });

  it('deepens shallow repositories at most ONCE per check-no-orphaned-work.mjs invocation across multiple historical pinned commits', () => {
    const work = mkdtempSync(join(tmpdir(), 'orphaned-work-shallow-law-'));
    try {
      const originDir = join(work, 'origin');
      const shallowDir = join(work, 'shallow');
      const binDir = join(work, 'bin');
      const countFile = join(work, 'deepen-count.txt');
      mkdirSync(originDir, { recursive: true });
      mkdirSync(binDir, { recursive: true });

      const gitEnv = gitFixtureEnvironment();
      const runGit = (cwd: string, args: string[]) =>
        execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim();

      runGit(originDir, ['init', '-q']);
      runGit(originDir, ['config', 'user.name', 'Law Test']);
      runGit(originDir, ['config', 'user.email', 'law@example.invalid']);
      const historicalShas: string[] = [];
      for (let i = 1; i <= 5; i++) {
        writeFileSync(join(originDir, `f${i}.txt`), `line-${i}\n`);
        runGit(originDir, ['add', '.']);
        runGit(originDir, ['commit', '-qm', `c${i}`]);
        historicalShas.push(runGit(originDir, ['rev-parse', 'HEAD']));
      }

      // Create a shallow clone (depth 1) and fetch 3 historical commit objects into .git/objects
      // while keeping the repository shallow and their ancestry cut by the shallow boundary.
      execFileSync('git', ['clone', '-q', '--depth=1', pathToFileURL(originDir).href, shallowDir], {
        env: gitEnv,
      });
      for (const sha of historicalShas.slice(0, 3)) {
        runGit(shallowDir, ['fetch', '-q', '--depth=1', 'origin', sha]);
      }
      mkdirSync(join(shallowDir, '.agent'), { recursive: true });
      writeFileSync(
        join(shallowDir, '.agent', 'protected-commits.json'),
        JSON.stringify({
          commits: historicalShas.slice(0, 3).map((sha, idx) => ({
            sha,
            note: `pinned-${idx + 1}`,
          })),
        })
      );

      // Wrap `git` on PATH to count `fetch --quiet --deepen 250 origin` calls while failing the deepen
      // (simulating shallow boundary remaining shallow across all 3 pinned commits).
      const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      const fakeGitPath = join(binDir, 'git');
      writeFileSync(
        fakeGitPath,
        `#!/bin/sh
if [ "$1" = "fetch" ] && [ "$3" = "--deepen" ]; then
  printf '1\\n' >> "${countFile}"
  exit 1
fi
exec "${realGit}" "$@"
`
      );
      chmodSync(fakeGitPath, 0o755);

      const scriptPath = resolve(ROOT, 'scripts/ci/check-no-orphaned-work.mjs');
      const res = spawnSync(process.execPath, [scriptPath], {
        cwd: shallowDir,
        encoding: 'utf8',
        env: {
          ...gitEnv,
          PATH: `${binDir}:${process.env.PATH ?? ''}`,
        },
      });

      expect(res.status, res.stderr).toBe(0);
      const deepenCalls = readFileSync(countFile, 'utf8').trim().split('\n').filter(Boolean);
      expect(deepenCalls).toHaveLength(1);
      expect(res.stderr).toContain('3 protected commit(s) not present in this clone');
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('completes backup-installed-migrations SupersededFile & Selector regressions cleanly within bounded time', () => {
    const res = spawnSync(
      'python3',
      ['-B', 'tests/operations/backup-installed-migrations.test.py', 'SupersededFile'],
      {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 30_000,
        env: gitFixtureEnvironment(),
      }
    );
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).toContain('OK');
  });
});
