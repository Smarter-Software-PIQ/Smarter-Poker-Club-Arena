import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { scanBusWiring } from '../../scripts/ci/check-bus-wiring.mjs';

const ROOT = resolve(__dirname, '../..');

const busEmit = vi.hoisted(() => vi.fn());
const incrementProgress = vi.hoisted(() => vi.fn());
const checkHandsPlayed = vi.hoisted(() => vi.fn());
const checkWins = vi.hoisted(() => vi.fn());
const recordLogin = vi.hoisted(() => vi.fn());

vi.mock('@/core/MasterBus', () => ({
  masterBus: {
    emit: busEmit,
  },
}));

vi.mock('@/services/AchievementService', () => ({
  achievementService: {
    incrementProgress,
    checkHandsPlayed,
    checkWins,
    recordLogin,
  },
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }),
      upsert: () => Promise.resolve({ error: null }),
    }),
    rpc: () => Promise.resolve({ error: null }),
  },
}));

vi.mock('@/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

import { achievementTriggerService } from '@/services/AchievementTriggerService';

describe('bus-wiring CI gate and allowlist lockstep', () => {
  it('passes check-bus-wiring.mjs strictly with zero dead listeners and zero stale entries', () => {
    const out = execFileSync(process.execPath, [resolve(ROOT, 'scripts/ci/check-bus-wiring.mjs')], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(out).toContain('[check-bus-wiring] OK');
  });

  it('keeps scripts/ci/bus-wiring.allowlist.json in exact lockstep with noDeadBusSubscriptions KNOWN_DEAD', () => {
    const allow = JSON.parse(
      readFileSync(resolve(ROOT, 'scripts/ci/bus-wiring.allowlist.json'), 'utf8')
    ) as Record<string, string>;
    const allowlistNames = Object.keys(allow)
      .filter((k) => !k.startsWith('_'))
      .sort();

    const lawTest = readFileSync(
      resolve(ROOT, 'tests/unit/noDeadBusSubscriptions.test.ts'),
      'utf8'
    );
    const knownDeadBlock = lawTest.match(
      /const KNOWN_DEAD = new Set(?:<string>)?\(\[([\s\S]*?)\]\);/
    );
    expect(knownDeadBlock).not.toBeNull();
    const knownDeadNames = [...(knownDeadBlock?.[1] ?? '').matchAll(/'([A-Z0-9_]+)'/g)]
      .map((m) => m[1])
      .sort();

    expect(allowlistNames).toEqual(knownDeadNames);
    expect(allowlistNames).toEqual([]);
  });

  it('catches adversarial bypasses (comments, test-only emits, template literals, const/spread, generics, aliases, helpers, unrelated emitters)', () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'bus-wiring-adv-'));
    try {
      mkdirSync(join(tmpRoot, 'src', '__tests__'), { recursive: true });

      writeFileSync(
        join(tmpRoot, 'src', 'events.ts'),
        `
        export const IMPORTED_DEAD_VAR = 'DEAD_IMPORTED_CONST' as const;
        export const IMPORTED_DEAD_LIST = ['DEAD_SPREAD_A', 'DEAD_SPREAD_B'] as const;
        export const LIVE_LIST = ['LIVE_FROM_SPREAD'] as const;
        `,
        'utf8'
      );

      writeFileSync(
        join(tmpRoot, 'src', 'consumer.ts'),
        `
        import { masterBus, masterBus as renamedBus } from './core/MasterBus';
        import { useMasterBusSubscription, useMasterBusSubscriptions } from './hooks/useMasterBusSubscription';
        import { IMPORTED_DEAD_VAR, IMPORTED_DEAD_LIST, LIVE_LIST } from './events';

        const LOCAL_DEAD_VAR = 'DEAD_LOCAL_CONST';
        const busAlias = masterBus;
        const localEmitter = { emit: (_ev: string, _p?: unknown) => {} };

        function onBus(ev: string, cb: () => void) {
          return masterBus.subscribe(ev, cb);
        }

        // Commented-out emitters must NEVER satisfy a live listener:
        // masterBus.emit('DEAD_COMMENTED_LINE', {});
        /* masterBus.emit('DEAD_COMMENTED_BLOCK', {}); */
        masterBus.subscribe('DEAD_COMMENTED_LINE', () => {});
        masterBus.subscribe('DEAD_COMMENTED_BLOCK', () => {});

        // Test-only emitters must NEVER satisfy a live listener:
        masterBus.subscribe('DEAD_TEST_ONLY', () => {});
        masterBus.subscribe('DEAD_SPEC_ONLY', () => {});
        masterBus.subscribe('DEAD_DUNDER_TESTS_ONLY', () => {});

        // Template literal, local const, imported const, direct & spread arrays:
        masterBus.subscribe(\`DEAD_TEMPLATE_LITERAL\`, () => {});
        masterBus.subscribe(LOCAL_DEAD_VAR, () => {});
        useMasterBusSubscription(IMPORTED_DEAD_VAR, () => {});
        useMasterBusSubscriptions([...IMPORTED_DEAD_LIST], () => {});
        useMasterBusSubscriptions(IMPORTED_DEAD_LIST, () => {});

        // TS generic type argument, aliased bus vars, helper wrapper:
        masterBus.subscribe<'DEAD_TS_GENERIC'>('DEAD_TS_GENERIC', () => {});
        busAlias.subscribeDebounced('DEAD_LOCAL_ALIAS', () => {}, 50);
        renamedBus.subscribe('DEAD_IMPORT_ALIAS', () => {});
        onBus('DEAD_HELPER_WRAPPER', () => {});

        // Unrelated emitter.emit() must NEVER mask a dead MasterBus listener:
        localEmitter.emit('DEAD_UNRELATED_EMITTER', {});
        masterBus.subscribe('DEAD_UNRELATED_EMITTER', () => {});

        // Genuine live MasterBus listeners + emitters (must NOT be flagged dead):
        useMasterBusSubscriptions([...LIVE_LIST], () => {});
        busAlias.emit(\`LIVE_FROM_SPREAD\`, {});
        masterBus.subscribe('LIVE_DIRECT', () => {});
        renamedBus.emit('LIVE_DIRECT', {});
        `,
        'utf8'
      );

      // Test files with masterBus.emit() must be skipped completely.
      writeFileSync(
        join(tmpRoot, 'src', 'consumer.test.ts'),
        `masterBus.emit('DEAD_TEST_ONLY', {});`,
        'utf8'
      );
      writeFileSync(
        join(tmpRoot, 'src', 'consumer.spec.tsx'),
        `masterBus.emit('DEAD_SPEC_ONLY', {});`,
        'utf8'
      );
      writeFileSync(
        join(tmpRoot, 'src', '__tests__', 'fake.ts'),
        `masterBus.emit('DEAD_DUNDER_TESTS_ONLY', {});`,
        'utf8'
      );

      const { listeners, emitted } = scanBusWiring({ rootDir: tmpRoot, roots: ['src'] });
      const dead = [...listeners.keys()].filter((name) => !emitted.has(name)).sort();

      expect(dead).toEqual([
        'DEAD_COMMENTED_BLOCK',
        'DEAD_COMMENTED_LINE',
        'DEAD_DUNDER_TESTS_ONLY',
        'DEAD_HELPER_WRAPPER',
        'DEAD_IMPORTED_CONST',
        'DEAD_IMPORT_ALIAS',
        'DEAD_LOCAL_ALIAS',
        'DEAD_LOCAL_CONST',
        'DEAD_SPEC_ONLY',
        'DEAD_SPREAD_A',
        'DEAD_SPREAD_B',
        'DEAD_TEMPLATE_LITERAL',
        'DEAD_TEST_ONLY',
        'DEAD_TS_GENERIC',
        'DEAD_UNRELATED_EMITTER',
      ]);
      expect(emitted.has('LIVE_FROM_SPREAD')).toBe(true);
      expect(emitted.has('LIVE_DIRECT')).toBe(true);
      expect(emitted.has('DEAD_UNRELATED_EMITTER')).toBe(false);
      expect(emitted.has('DEAD_COMMENTED_LINE')).toBe(false);
      expect(emitted.has('DEAD_TEST_ONLY')).toBe(false);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe('AchievementTriggerService announces every unlock path on MasterBus', () => {
  beforeEach(() => {
    busEmit.mockReset();
    incrementProgress.mockReset();
    checkHandsPlayed.mockReset().mockResolvedValue([]);
    checkWins.mockReset().mockResolvedValue([]);
    recordLogin.mockReset();
  });

  it('emits ACHIEVEMENT_UNLOCKED and MILESTONE_UNLOCKED on tournament completion unlocks', async () => {
    const playedAch = {
      id: 'tourney_played_50',
      name: 'Tournament Regular',
      description: 'Play 50 tournaments',
      icon: 'trophy',
      rarity: 'rare',
    };
    const winAch = {
      id: 'tourney_win_1',
      name: 'First Champion',
      description: 'Win your first tournament',
      icon: 'crown',
      rarity: 'epic',
    };
    incrementProgress
      .mockResolvedValueOnce({ unlocked: true, achievement: playedAch })
      .mockResolvedValueOnce({ unlocked: true, achievement: winAch });

    const res = await achievementTriggerService.onTournamentComplete('user-42', {
      position: 1,
      entries: 50,
      won: true,
      prizeAmount: 1000,
    });

    expect(res.triggeredAchievements).toHaveLength(2);
    expect(busEmit).toHaveBeenCalledWith(
      'ACHIEVEMENT_UNLOCKED',
      expect.objectContaining({
        userId: 'user-42',
        achievementId: 'tourney_played_50',
        name: 'Tournament Regular',
      })
    );
    expect(busEmit).toHaveBeenCalledWith(
      'MILESTONE_UNLOCKED',
      expect.objectContaining({
        userId: 'user-42',
        milestoneId: 'tourney_played_50',
        milestoneName: 'Tournament Regular',
      })
    );
    expect(busEmit).toHaveBeenCalledWith(
      'ACHIEVEMENT_UNLOCKED',
      expect.objectContaining({
        userId: 'user-42',
        achievementId: 'tourney_win_1',
        name: 'First Champion',
      })
    );
    expect(busEmit).toHaveBeenCalledWith(
      'MILESTONE_UNLOCKED',
      expect.objectContaining({
        userId: 'user-42',
        milestoneId: 'tourney_win_1',
        milestoneName: 'First Champion',
      })
    );
  });

  it('emits ACHIEVEMENT_UNLOCKED and MILESTONE_UNLOCKED on friend-added unlocks', async () => {
    const friendAch = {
      id: 'friends_5',
      name: 'Social Butterfly',
      description: 'Add 5 friends',
      icon: 'users',
      rarity: 'common',
    };
    incrementProgress
      .mockResolvedValueOnce({ unlocked: true, achievement: friendAch })
      .mockResolvedValueOnce({ unlocked: false });

    const res = await achievementTriggerService.onFriendAdded('user-77');

    expect(res.triggeredAchievements).toHaveLength(1);
    expect(busEmit).toHaveBeenCalledWith(
      'ACHIEVEMENT_UNLOCKED',
      expect.objectContaining({
        userId: 'user-77',
        achievementId: 'friends_5',
        name: 'Social Butterfly',
      })
    );
    expect(busEmit).toHaveBeenCalledWith(
      'MILESTONE_UNLOCKED',
      expect.objectContaining({
        userId: 'user-77',
        milestoneId: 'friends_5',
        milestoneName: 'Social Butterfly',
      })
    );
  });
});
