import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { PLO_LIGHTNING_GAME, type PloLightningDemand } from './PloLightningDemand.js';
import { readPloLightningDemand } from './PloLightningDemandRead.js';
import {
  PLO_LIGHTNING_POST_HUMAN_DEMAND_CACHE_TTL_MS,
  invalidatePloLightningPostHumanDemandCache,
  readPloLightningPostHumanDemandCoalesced,
} from './ploLightningPostHumanDemandCache.js';

const BASE_TIME_MS = Date.parse('2026-12-21T12:00:00.000Z');

const SAMPLE_DEMAND: PloLightningDemand = {
  game_id: PLO_LIGHTNING_GAME,
  event_id: '00000000-0000-4000-8000-000000000001',
  continues: true,
  wind_down: false,
};

const UPDATED_DEMAND: PloLightningDemand = {
  game_id: PLO_LIGHTNING_GAME,
  event_id: '00000000-0000-4000-8000-000000000002',
  continues: false,
  wind_down: true,
};

describe('LAW: fn_plo_lightning_post_human_demand single-flight coalescer and 3,000 ms cache', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: BASE_TIME_MS });
    invalidatePloLightningPostHumanDemandCache();
  });

  afterEach(() => {
    invalidatePloLightningPostHumanDemandCache();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. coalesces concurrent calls sharing a supabase client into 1 underlying RPC call with independent clones', async () => {
    let resolveRpc!: (value: { data: PloLightningDemand; error: null }) => void;
    const rpc = vi.fn(
      (_fn: string) =>
        new Promise<{ data: PloLightningDemand; error: null }>((resolve) => {
          resolveRpc = resolve;
        })
    );
    const sharedSupabase = { rpc };

    const fleetSeedCall = readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
      sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
    );
    const fleetOfferCall = readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
      sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
    );
    const rotatorCall = readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
      sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
    );

    expect(rpc).toHaveBeenCalledTimes(1);
    resolveRpc({ data: { ...SAMPLE_DEMAND }, error: null });

    const [r1, r2, r3] = await Promise.all([fleetSeedCall, fleetOfferCall, rotatorCall]);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(r1.data).toEqual(SAMPLE_DEMAND);
    expect(r2.data).toEqual(SAMPLE_DEMAND);
    expect(r3.data).toEqual(SAMPLE_DEMAND);
    expect(r1.data).not.toBe(r2.data);
    expect(r2.data).not.toBe(r3.data);
  });

  it('2. reuses cached results within 3,000 ms with defensive row/object cloning and refreshes after 3,000 ms', async () => {
    expect(PLO_LIGHTNING_POST_HUMAN_DEMAND_CACHE_TTL_MS).toBe(3_000);

    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: { ...SAMPLE_DEMAND }, error: null })
      .mockResolvedValueOnce({ data: { ...UPDATED_DEMAND }, error: null });
    const sharedSupabase = { rpc };

    const first = await readPloLightningDemand(() =>
      readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
        sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
      )
    );
    expect(first).toEqual(SAMPLE_DEMAND);
    expect(rpc).toHaveBeenCalledTimes(1);

    // Mutate caller's returned object to prove cached payload is protected
    (first as { continues: boolean }).continues = false;

    vi.advanceTimersByTime(PLO_LIGHTNING_POST_HUMAN_DEMAND_CACHE_TTL_MS - 1);
    const withinTtl = await readPloLightningDemand(() =>
      readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
        sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
      )
    );
    expect(withinTtl).toEqual(SAMPLE_DEMAND);
    expect(withinTtl?.continues).toBe(true);
    expect(rpc).toHaveBeenCalledTimes(1);

    // Also prove array row payloads receive defensive per-row shallow clones
    const rowRpc = vi.fn(
      async (_fn: string): Promise<{ data: PloLightningDemand[]; error: null }> => ({
        data: [{ ...SAMPLE_DEMAND }],
        error: null,
      })
    );
    const rowClient = { rpc: rowRpc };
    const rowsA = await readPloLightningPostHumanDemandCoalesced(rowClient, () =>
      rowClient.rpc('fn_plo_lightning_post_human_demand')
    );
    rowsA.data[0].continues = false;
    rowsA.data.push({ ...UPDATED_DEMAND });
    const rowsB = await readPloLightningPostHumanDemandCoalesced(rowClient, () =>
      rowClient.rpc('fn_plo_lightning_post_human_demand')
    );
    expect(rowRpc).toHaveBeenCalledTimes(1);
    expect(rowsB.data).toHaveLength(1);
    expect(rowsB.data[0].continues).toBe(true);

    // Past 3,000 ms TTL -> refreshes cleanly
    vi.advanceTimersByTime(2);
    const refreshed = await readPloLightningDemand(() =>
      readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
        sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
      )
    );
    expect(refreshed).toEqual(UPDATED_DEMAND);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('3. invalidatePloLightningPostHumanDemandCache forces an immediate fresh RPC and isolates distinct mock clients', async () => {
    const rpcA = vi
      .fn()
      .mockResolvedValueOnce({ data: { ...SAMPLE_DEMAND }, error: null })
      .mockResolvedValueOnce({ data: { ...UPDATED_DEMAND }, error: null });
    const clientA = { rpc: rpcA };

    const rpcB = vi.fn().mockResolvedValue({ data: { ...UPDATED_DEMAND }, error: null });
    const clientB = { rpc: rpcB };

    const a1 = await readPloLightningPostHumanDemandCoalesced(clientA, () =>
      clientA.rpc('fn_plo_lightning_post_human_demand')
    );
    const b1 = await readPloLightningPostHumanDemandCoalesced(clientB, () =>
      clientB.rpc('fn_plo_lightning_post_human_demand')
    );
    expect(a1.data).toEqual(SAMPLE_DEMAND);
    expect(b1.data).toEqual(UPDATED_DEMAND);
    expect(rpcA).toHaveBeenCalledTimes(1);
    expect(rpcB).toHaveBeenCalledTimes(1);

    invalidatePloLightningPostHumanDemandCache(clientA);

    const a2 = await readPloLightningPostHumanDemandCoalesced(clientA, () =>
      clientA.rpc('fn_plo_lightning_post_human_demand')
    );
    const b2 = await readPloLightningPostHumanDemandCoalesced(clientB, () =>
      clientB.rpc('fn_plo_lightning_post_human_demand')
    );
    expect(a2.data).toEqual(UPDATED_DEMAND);
    expect(b2.data).toEqual(UPDATED_DEMAND);
    expect(rpcA).toHaveBeenCalledTimes(2);
    // clientB was untouched by clientA-scoped invalidation
    expect(rpcB).toHaveBeenCalledTimes(1);
  });

  it('4. never caches RPC error payloads, null payloads, or thrown exceptions', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'transient_db_error' } })
      .mockRejectedValueOnce(new Error('socket_hang_up'))
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { ...SAMPLE_DEMAND }, error: null });
    const sharedSupabase = { rpc };

    const errResp = await readPloLightningDemand(() =>
      readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
        sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
      )
    );
    expect(errResp).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(1);

    const thrownResp = await readPloLightningDemand(() =>
      readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
        sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
      )
    );
    expect(thrownResp).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(2);

    const nullResp = await readPloLightningDemand(() =>
      readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
        sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
      )
    );
    expect(nullResp).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(3);

    const recovered = await readPloLightningDemand(() =>
      readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
        sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
      )
    );
    expect(recovered).toEqual(SAMPLE_DEMAND);
    expect(rpc).toHaveBeenCalledTimes(4);

    // Subsequent call within TTL now reuses the valid 4th response
    const cachedAfterRecovery = await readPloLightningDemand(() =>
      readPloLightningPostHumanDemandCoalesced(sharedSupabase, () =>
        sharedSupabase.rpc('fn_plo_lightning_post_human_demand')
      )
    );
    expect(cachedAfterRecovery).toEqual(SAMPLE_DEMAND);
    expect(rpc).toHaveBeenCalledTimes(4);
  });

  it('5. routes all 3 engine call sites through readPloLightningPostHumanDemandCoalesced while preserving exact RPC source pins', () => {
    const fleet = readFileSync(new URL('./HorseFleetManager.ts', import.meta.url), 'utf8');
    const rotator = readFileSync(new URL('./HorseSessionRotator.ts', import.meta.url), 'utf8');

    // Preserve exact source pins checked by LightningGamesAlwaysRun.law.test.ts and HorseSeatChange.test.ts
    expect(fleet.split("supabase.rpc('fn_plo_lightning_post_human_demand')").length - 1).toBe(2);
    expect([...rotator.matchAll(/\.rpc\('([^']+)'/g)].map((m) => m[1])).toEqual([
      'fn_plo_lightning_post_human_demand',
    ]);
    expect(rotator.match(/\.rpc\(/g)).toHaveLength(1);

    // Every call site in HorseFleetManager (2) and HorseSessionRotator (1) must coalesce
    const fleetCoalescedMatches = [
      ...fleet.matchAll(
        /readPloLightningPostHumanDemandCoalesced\(\s*supabase,\s*\(\)\s*=>\s*supabase\.rpc\('fn_plo_lightning_post_human_demand'\)\s*\)/g
      ),
    ];
    expect(fleetCoalescedMatches).toHaveLength(2);

    const rotatorCoalescedMatches = [
      ...rotator.matchAll(
        /readPloLightningPostHumanDemandCoalesced\(\s*supabase,\s*\(\)\s*=>\s*supabase\.rpc\('fn_plo_lightning_post_human_demand'\)\s*\)/g
      ),
    ];
    expect(rotatorCoalescedMatches).toHaveLength(1);

    // Fleet invalidates cache on cash seat vacate/arrival lifecycle events
    expect(fleet).toContain('invalidatePloLightningPostHumanDemandCache(supabase)');
  });
});
