import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
