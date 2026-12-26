import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  ClusterController,
  tickOpenedATable,
  type ClusterControllerDeps,
} from './ClusterController.js';
import { ENGINE_CHANGE_FEED_CHANNELS } from '../services/supabase/engineChangeFeed.js';

vi.mock('../services/supabase/client.js', () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));

function build(actions: unknown[], over: Partial<ClusterControllerDeps> = {}) {
  const ensureEngine = vi.fn(async () => true);
  const newlyOpenedTables = vi.fn(async () => ['new-table']);
  const rpc = vi.fn(async () => ({
    data: {
      ok: true,
      games: 1,
      ticked: 1,
      errors: 0,
      rested: 0,
      results: [
        {
          game_id: 'g1',
          main1_table_id: null,
          enabled: true,
          result: { ok: true, actions, seated_total: 0 },
        },
      ],
      rested_games: [],
    },
    error: null,
  }));
  const controller = new ClusterController({
    eligibleHorseCount: () => 0,
    eligibleCounts: () => new Map(),
    ensureEngine,
    hasEngine: () => false,
    seatedCount: async () => 0,
    newlyOpenedTables,
    frozen: () => false,
    rpc: rpc as unknown as ClusterControllerDeps['rpc'],
    ...over,
  });
  return { controller, ensureEngine, newlyOpenedTables };
}

describe('a new table has its dealer before its players', () => {
  it('starts the engine of a table the tick just opened, with nobody seated yet', async () => {
    const { controller, ensureEngine, newlyOpenedTables } = build([
      { feeder: 'opened', buyers: 2 },
    ]);
    await controller.tick();
    await vi.waitFor(() => expect(ensureEngine).toHaveBeenCalledWith('new-table'));
    expect(newlyOpenedTables).toHaveBeenCalledWith('g1');
  });

  it('never makes the pass wait for a dealer that has nobody to deal to', async () => {
    const { controller } = build([{ feeder: 'opened' }], {
      ensureEngine: () => new Promise<boolean>(() => {}),
    });
    const summary = await controller.tick();
    expect(summary.ticked).toBe(1);
  });

  it('reads nothing for a tick that opened no table, and starts no second dealer', async () => {
    const quiet = build([{ moves_planned: 1 }, { closed: 't9' }]);
    await quiet.controller.tick();
    expect(quiet.newlyOpenedTables).not.toHaveBeenCalled();
    const owned = build([{ feeder: 'opened' }], { hasEngine: () => true });
    await owned.controller.tick();
    await vi.waitFor(() => expect(owned.newlyOpenedTables).toHaveBeenCalled());
    await Promise.resolve();
    expect(owned.ensureEngine).not.toHaveBeenCalled();
  });

  it('knows every shape the SQL reports an opened table in', () => {
    for (const key of ['feeder', 'feeder1', 'main1'])
      expect(tickOpenedATable([{ [key]: 'opened' }])).toBe(true);
    expect(tickOpenedATable([{ main1: 'reopened' }])).toBe(false);
    expect(tickOpenedATable(undefined)).toBe(false);
  });

  it('is told the moment somebody joins a waiting list, by the trigger that writes it', () => {
    const event = ENGINE_CHANGE_FEED_CHANNELS.cashGameWaitlistJoined;
    const sql = readFileSync(
      new URL(
        '../../../supabase/migrations/20261226145648_a_waiting_list_join_wakes_its_game.sql',
        import.meta.url
      ),
      'utf8'
    );
    expect(sql).toContain(`'${event}', 'engine:change-feed', true`);
    const server = readFileSync(new URL('../GameServer.ts', import.meta.url), 'utf8');
    expect(server).toMatch(
      /ENGINE_CHANGE_FEED_CHANNELS\.cashGameWaitlistJoined,[\s\S]{0,160}clusterController\.wake\(row\.game_id, \{ now: true \}\)/
    );
    expect(server).toMatch(/newlyOpenedTables: async \(gameId\)/);
  });
});
