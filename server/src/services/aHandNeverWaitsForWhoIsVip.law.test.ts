/**
 * A HAND NEVER WAITS TO LEARN WHO IS VIP (2026-12-23).
 *
 * The free first week and a pass are not in the profile row, so the engine asks public.fn_vip_entitlement
 * (services/vipEntitlement.ts). The roster read is on the path of every deal and reconnect protection is decided in
 * the middle of a hand, so neither may wait for that answer: the roster starts the ask and returns, and protection
 * reads what is already held. When the answer cannot be read, what the profile row gave before still stands.
 *
 * THIS LAW FAILS WHEN the roster read waits for, or fails with, the entitlement read; when a held answer outlives
 * its own end; when a failed read takes protection away; or when a dealing module reads the entitlement itself.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reconnectProtectionSeconds } from '../engine/reconnectProtection.js';
import { TimeBankEngine, VIP_MONTHLY_TIME_BANKS } from '../engine/TimeBankEngine.js';
import { supabase } from './supabase/client.js';
import { loadSeatedPlayers } from './supabase/tables.js';
import {
  WARM_IN_FLIGHT_MAX,
  WARM_REFRESH_MS,
  WARM_RETRY_MS,
  __resetVipEntitlementForTests,
  heldReconnectUntil,
  readVipEntitlement,
  vipEntitlementIncludes,
  warmReconnectEntitlement,
} from './vipEntitlement.js';

vi.mock('./errorReporter.js', async (original) => ({
  ...(await original<typeof import('./errorReporter.js')>()),
  reportError: vi.fn(),
}));

type Answer = { data: unknown; error: { message: string } | null };
const week = (endsAt: number | null, on = true): Answer => ({
  data: [
    {
      state: on ? 'trial' : 'none',
      ends_at: endsAt === null ? null : new Date(endsAt).toISOString(),
      features: { offline_protection: on, rabbit_hunt: on, player_hud: on },
    },
  ],
  error: null,
});
let rpc: ReturnType<typeof vi.fn>;
const answers = (next: () => Promise<Answer>) =>
  rpc.mockImplementation(() => ({ abortSignal: next }));
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-23T12:00:00Z') });
  __resetVipEntitlementForTests();
  rpc = vi.fn();
  vi.spyOn(supabase, 'rpc').mockImplementation(rpc as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const roster = (profile: Record<string, unknown>) => {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is']) q[m] = () => q;
  q.order = () =>
    Promise.resolve({
      data: [
        {
          id: 's',
          user_id: 'u',
          occupancy_id: 'o',
          seat_number: 1,
          stack: 5,
          profile: { id: 'u', ...profile },
        },
      ],
      error: null,
    });
  vi.spyOn(supabase, 'from').mockReturnValue(q as never);
};
const protection = async () =>
  reconnectProtectionSeconds((await loadSeatedPlayers('t'))[0]!.reconnect_membership);

describe('the roster read never waits for the entitlement', () => {
  it('deals the hand while the answer is still pending, and uses it on a later hand', async () => {
    roster({ is_vip: false, vip_expires_at: null });
    let answer!: (a: Answer) => void;
    answers(() => new Promise((resolve) => (answer = resolve)));
    expect(await protection()).toBe(30);
    expect(rpc).toHaveBeenCalledExactlyOnceWith('fn_vip_entitlement', { p_user_id: 'u' });
    answer(week(Date.now() + 60_000));
    await settle();
    expect(await protection()).toBe(45);
    expect(rpc, 'one ask, not one a hand').toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await protection(), 'the answer ends when it says it does').toBe(30);
  });

  it('a read that fails, or throws at once, changes nothing', async () => {
    roster({ is_vip: false, vip_expires_at: null });
    answers(async () => ({ data: null, error: { message: 'down' } }));
    expect(await protection()).toBe(30);
    await settle();
    vi.setSystemTime(Date.now() + WARM_RETRY_MS);
    rpc.mockImplementation(() => {
      throw new Error('no client');
    });
    expect(await protection()).toBe(30);
    await settle();
  });

  it('a member is protected by the row alone and is not asked about', async () => {
    roster({ is_vip: true, vip_expires_at: null });
    expect(await protection()).toBe(45);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('the held answer', () => {
  it('survives a failed refresh until its own end', async () => {
    const end = Date.now() + WARM_REFRESH_MS * 3;
    answers(async () => week(end));
    warmReconnectEntitlement(['u']);
    await settle();
    expect(heldReconnectUntil('u')).toBe(end);
    vi.setSystemTime(Date.now() + WARM_REFRESH_MS);
    answers(async () => ({ data: null, error: { message: 'down' } }));
    warmReconnectEntitlement(['u']);
    await settle();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(heldReconnectUntil('u')).toBe(end);
  });

  it('is given up when the server says it is over', async () => {
    answers(async () => week(Date.now() + 1e9));
    warmReconnectEntitlement(['u']);
    await settle();
    vi.setSystemTime(Date.now() + WARM_REFRESH_MS);
    answers(async () => week(null, false));
    warmReconnectEntitlement(['u']);
    await settle();
    expect(heldReconnectUntil('u')).toBe(0);
  });

  it('is asked for by a few reads at a time', () => {
    answers(() => new Promise(() => {}));
    warmReconnectEntitlement(Array.from({ length: 50 }, (_, i) => `u${i}`));
    expect(rpc).toHaveBeenCalledTimes(WARM_IN_FLIGHT_MAX);
  });
});

describe('the answer itself', () => {
  it('includes a feature until its end, and nothing for a player nobody knows', async () => {
    answers(async () => week(Date.now() + 1000));
    const answer = await readVipEntitlement('u');
    expect(vipEntitlementIncludes(answer, 'player_hud')).toBe(true);
    expect(vipEntitlementIncludes(answer, 'player_hud', Date.now() + 1000)).toBe(false);
    answers(async () => ({ data: [], error: null }));
    expect(vipEntitlementIncludes(await readVipEntitlement('u'), 'player_hud')).toBe(false);
  });

  it.each<[string, Answer]>([
    ['an error', { data: null, error: { message: 'down' } }],
    ['no rows at all', { data: null, error: null }],
    ['an unknown shape', { data: [{ state: 'vip' }], error: null }],
    ['an unreadable end', { data: [{ ends_at: 'soon', features: {} }], error: null }],
  ])('rejects on %s, so the caller falls back', async (_name, answer) => {
    answers(async () => answer);
    await expect(readVipEntitlement('u')).rejects.toThrow('fn_vip_entitlement');
  });
});

describe('the engine source', () => {
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  it('no dealing module asks for itself', () => {
    for (const f of [
      '../engine/ServerTableEngineDealing.ts',
      '../engine/ServerTableEngineTurns.ts',
      '../engine/ServerTableEngineRunout.ts',
      '../engine/ServerTableEngineBase.ts',
      '../engine/DisconnectEngine.ts',
      '../engine/reconnectProtection.ts',
    ])
      expect(read(f), f).not.toMatch(/from '[^']*vipEntitlement|rpc\(\s*'fn_vip_entitlement/);
    expect(read('./supabase/tables.ts')).not.toMatch(/await\s+(?:warmReconnect|readVip)/);
  });

  it('a table that sets no ceiling gets the ruled VIP month, 4,000 seconds', () => {
    expect(VIP_MONTHLY_TIME_BANKS * 20).toBe(4000);
    const config = (new TimeBankEngine({} as never) as unknown as Record<string, unknown>)
      .DEFAULT_CONFIG;
    expect(config).toMatchObject({ totalBankSeconds: 4000, maxUses: 200, secondsPerUse: 20 });
    for (const f of ['../engine/ServerTableEngineBase.ts', '../lightning/LightningHandHost.ts'])
      expect(read(f), f).not.toMatch(/time_bank_max_uses \?\? \d/);
  });
});
