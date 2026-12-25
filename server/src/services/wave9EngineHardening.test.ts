import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { backoffForRefusal } from './HorseDiamondSpins.js';
import { GameServer } from '../GameServer.js';
import { HELD_STALL_MS } from '../engine/heldTableStall.js';

const SERVER_ROOT = resolve(__dirname, '../..');

describe('Wave 9: engine runtime packaging, refusal backoffs, and honest retained-hand stall reporting', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ships HorseLeagueComputeProcess and HorseLeagueComputeWorker in tsconfig.runtime.json and .dockerignore', () => {
    const runtimeTsconfig = readFileSync(resolve(SERVER_ROOT, 'tsconfig.runtime.json'), 'utf8');
    const dockerignore = readFileSync(resolve(SERVER_ROOT, '.dockerignore'), 'utf8');

    expect(runtimeTsconfig).not.toContain('src/benchmark/HorseLeagueComputeProcess.ts');
    expect(runtimeTsconfig).not.toContain('src/benchmark/HorseLeagueComputeWorker.ts');
    expect(dockerignore).not.toContain('src/benchmark/HorseLeagueComputeProcess.ts');
    expect(dockerignore).not.toContain('src/benchmark/HorseLeagueComputeWorker.ts');
  });

  it('backs off HorseDiamondSpins for 60 minutes on SESSION_REVOKED instead of tight-looping', () => {
    expect(backoffForRefusal('SESSION_REVOKED')).toBe(60 * 60_000);
    expect(backoffForRefusal('session revoked by auth')).toBe(60 * 60_000);
  });

  it('counts cash tables held by retainedHandHolds past HELD_STALL_MS in GameServer stalledTables', () => {
    const fixedNow = Date.UTC(2026, 11, 15, 18, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    const server = Object.create(GameServer.prototype) as GameServer;
    (server as unknown as { tableEngines: Map<string, unknown> }).tableEngines = new Map();
    (server as unknown as { tournamentEngines: Map<string, unknown> }).tournamentEngines =
      new Map();
    (
      server as unknown as {
        retainedHandHolds: Map<string, { code: string; until: number; heldSince?: number }>;
      }
    ).retainedHandHolds = new Map([
      [
        'f80ea913-e7cf-4c82-a1d8-2356686d8045',
        {
          code: 'retained_hand_uncommitted',
          until: fixedNow + 300_000,
          heldSince: fixedNow - (HELD_STALL_MS + 30_000),
        },
      ],
      [
        'fresh-hold-table',
        {
          code: 'retained_hand_uncommitted',
          until: fixedNow + 300_000,
          heldSince: fixedNow - 5_000,
        },
      ],
    ]);

    const held = (
      server as unknown as {
        heldStalledTables: (exclude: ReadonlySet<string>) => Array<{
          tableId: string;
          reason: string;
          heldBy: string[];
          secsIdle: number;
        }>;
      }
    ).heldStalledTables(new Set());

    expect(held).toHaveLength(1);
    expect(held[0]?.tableId).toBe('f80ea913-e7cf-4c82-a1d8-2356686d8045');
    expect(held[0]?.reason).toBe('held_original_unstarted');
    expect(held[0]?.heldBy).toEqual(['retained_hand_refusal:retained_hand_uncommitted']);
    expect(held[0]?.secsIdle).toBeGreaterThanOrEqual(90);
  });
});
