/**
 * Claim All under the daily activity cap (2026-12-24, alert 371597).
 *
 * When a reward larger than the room left today is paid first, the player is
 * credited but no reward is finished. The page must still say how much was
 * paid, and the production check must expect the answer the page really gives.
 */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: vi.fn() } }));
vi.mock('../../src/services/DailyChallengeService', () => ({
  DAILY_MISSION_REROLL_COST: 1,
  dailyChallengeService: { claimChallenges: vi.fn(), getDashboard: vi.fn() },
}));
vi.mock('../../src/services/HapticService', () => ({ triggerHaptic: vi.fn() }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/lib/analytics', () => ({ capture: vi.fn() }));
vi.mock('../../src/services/DailyMissionTelemetryService', () => ({
  dailyMissionReasonCode: () => 'unknown',
  recordDailyMissionOperation: vi.fn(),
}));
import { useDailyMissionActions } from '../../src/components/challenges/dashboard/useDailyMissionActions';
import { dailyChallengeService } from '../../src/services/DailyChallengeService';
import { recordDailyMissionOperation } from '../../src/services/DailyMissionTelemetryService';
import { formatPopupText } from '../../src/utils/popupStyle';
import { claimAllAnswer } from '../e2e/support/claimAllAnswer';

const mission = (id: string) => ({ id, tier: 'monthly', challenge: { name: id } }) as any;
const vault = [mission('monthly'), mission('daily')];

async function claimAll(claimedIds: string[], credited: number) {
  const toast = { info: vi.fn(), error: vi.fn() };
  vi.mocked(dailyChallengeService.getDashboard).mockResolvedValue({
    vault: { items: vault },
  } as any);
  vi.mocked(dailyChallengeService.claimChallenges).mockResolvedValue({
    claimedIds,
    alreadyClaimedIds: [],
    limitedIds: vault.map((v) => v.id).filter((id) => !claimedIds.includes(id)),
    diamondsCredited: credited,
    challengeDiamonds: credited,
    milestoneDiamonds: 0,
    settlementDiamondBalance: 7_000 + credited,
  } as any);
  const { result } = renderHook(() =>
    useDailyMissionActions({
      userId: 'player',
      diamondBalance: 7_000,
      challenges: vault,
      setChallenges: vi.fn(),
      setRewardVault: vi.fn(),
      installDashboardProjection: vi.fn(),
      loadChallenges: vi.fn().mockResolvedValue(undefined),
      refs: { mutationEpochRef: { current: 0 }, diamondBalanceRef: { current: 7_000 } },
      isMountedRef: { current: true },
      toast: toast as any,
    })
  );
  await act(() => result.current.handleClaimAll());
  const seen = { reward: result.current.reward, notices: toast.info.mock.calls.map(([m]) => m) };
  act(() => result.current.setReward(null));
  expect(toast.error).not.toHaveBeenCalled();
  return seen;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('claim all, when the cap pays part of one reward', () => {
  // The two production failures: 300 a day, less a 15 or 30 diamond reward claimed first.
  it.each([285, 270])(
    'says %i diamonds were paid, and the check expects that notice',
    async (paid) => {
      const seen = await claimAll([], paid);
      const answer = claimAllAnswer({ claimedIds: [], diamondsCredited: paid });
      expect(seen.reward).toBeNull();
      expect(answer.shows).toBe('notice');
      if (answer.shows === 'notice') {
        expect(seen.notices.map((m) => formatPopupText(m))).toEqual([answer.text]);
      }
    }
  );

  it.each([
    [[], 285, 0],
    [['daily'], 285, 1],
  ])('leaves one success receipt when diamonds were paid (%j)', async (claimed, paid, count) => {
    await claimAll(claimed as string[], paid as number);
    expect(vi.mocked(recordDailyMissionOperation).mock.calls.map(([call]) => call)).toEqual([
      expect.objectContaining({ event: 'claim_all_succeeded', itemCount: count }),
    ]);
  });

  it('leaves no success receipt when nothing was paid', async () => {
    await claimAll([], 0);
    expect(recordDailyMissionOperation).not.toHaveBeenCalled();
  });

  it('shows the settlement dialog, and the check expects it, once any reward is finished', async () => {
    const seen = await claimAll(['daily'], 285);
    expect(seen.reward).toMatchObject({ diamonds: 285 });
    expect(claimAllAnswer({ claimedIds: ['daily'], diamondsCredited: 285 }).shows).toBe('dialog');
  });
});
