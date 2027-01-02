/**
 * ════════════════════════════════════════════════════════════════════════════════════
 *  ACHIEVEMENT TRIGGER SERVICE — Auto-Award Engine
 * ════════════════════════════════════════════════════════════════════════════════════
 *
 * Connects poker engine events to achievement progress.
 * Listens for hand completions, showdowns, wins, and special conditions
 * to automatically increment achievement progress.
 */

import { supabase } from '../lib/supabase';
import { achievementService, type Achievement } from './AchievementService';
import { masterBus } from '../core/MasterBus';
import { reportError } from '../utils/errorReporter';
import { whenActionLaneClear } from '../lib/actionLane';

// ════════════════════════════════════════════════════════════════════════════════════
// TYPES
// ════════════════════════════════════════════════════════════════════════════════════
interface TriggerResult {
  triggeredAchievements: Achievement[];
  /** Diamonds the SERVER credited for these unlocks (never a client estimate). */
  diamondsAwarded: number;
}

// ════════════════════════════════════════════════════════════════════════════════════
// CHALLENGE COMPLETION NOTICE
// ════════════════════════════════════════════════════════════════════════════════════

/**
 * Announce finished challenges wherever the player happens to be.
 *
 * SHOW_TOAST is routed to the live ToastProvider by BusToastBridge, which is
 * mounted once at the app root -- so this works from a table, the lobby, or a
 * tournament screen without any of them knowing challenges exist.
 *
 * Deliberately says what was WON and that it is waiting to be claimed. "Daily
 * challenge complete" alone gives the player nothing to act on, and an unclaimed
 * reward they never hear about is the same as no reward at all.
 */
// ════════════════════════════════════════════════════════════════════════════════════
// SERVICE
// ════════════════════════════════════════════════════════════════════════════════════
const MAX_WINS_CACHE_USERS = 256;

class AchievementTriggerServiceClass {
  /** Per-user promise queue, so hands that end together on two tables count each win once. */
  private handCompleteQueueByUser = new Map<string, Promise<void>>();
  /** Bounded per-user win count seeded from training_user_achievements (wins_10/100/1000). */
  private winsCountByUser = new Map<string, number>();

  clearSessionCaches(): void {
    this.winsCountByUser.clear();
  }

  private cacheUserWins(userId: string, wins: number): void {
    this.winsCountByUser.delete(userId);
    if (this.winsCountByUser.size >= MAX_WINS_CACHE_USERS) {
      const oldest = this.winsCountByUser.keys().next().value;
      if (oldest !== undefined) this.winsCountByUser.delete(oldest);
    }
    this.winsCountByUser.set(userId, wins);
  }

  /**
   * Read the player's real cumulative win progress from `training_user_achievements`
   * once per session (player_stats has no hands_won/total_wins column in Postgres).
   */
  private async resolveCurrentWins(userId: string): Promise<{ count: number; ok: boolean }> {
    const cached = this.winsCountByUser.get(userId);
    if (cached !== undefined) return { count: cached, ok: true };
    try {
      const { data: rows, error } = await supabase
        .from('training_user_achievements')
        .select('achievement_id, progress')
        .eq('user_id', userId)
        .in('achievement_id', ['wins_10', 'wins_100', 'wins_1000']);
      if (error) {
        reportError(error, 'AchievementTriggerService.resolveCurrentWins');
        return { count: 0, ok: false };
      }
      let maxWins = 0;
      if (Array.isArray(rows)) {
        for (const row of rows as Array<{ progress?: unknown }>) {
          const p = Number(row?.progress);
          if (Number.isFinite(p) && p > maxWins) maxWins = Math.floor(p);
        }
      }
      return { count: maxWins, ok: true };
    } catch {
      return { count: 0, ok: false };
    }
  }

  /**
   * Process a completed hand and check for achievements
   * Called after HAND_COMPLETE (HandPersistenceService was deleted 2026-08-29; the engine owns hand persistence)
   */
  async onHandComplete(
    userId: string,
    handData: {
      won: boolean;
      potSize: number;
      showdown: boolean;
    }
  ): Promise<TriggerResult> {
    const prev = this.handCompleteQueueByUser.get(userId) ?? Promise.resolve();
    let runResult: TriggerResult = { triggeredAchievements: [], diamondsAwarded: 0 };
    const current = prev
      .catch(() => {})
      .then(async () => {
        runResult = await this.processHandComplete(userId, handData);
      });
    const tail = current.finally(() => {
      if (this.handCompleteQueueByUser.get(userId) === tail) {
        this.handCompleteQueueByUser.delete(userId);
      }
    });
    this.handCompleteQueueByUser.set(userId, tail);
    await current;
    return runResult;
  }

  private async processHandComplete(
    userId: string,
    handData: {
      won: boolean;
      potSize: number;
      showdown: boolean;
    }
  ): Promise<TriggerResult> {
    const result: TriggerResult = {
      triggeredAchievements: [],
      diamondsAwarded: 0,
    };

    // Never contend with the viewer's active decision on another table.
    await whenActionLaneClear();

    // 1. Increment hands played
    const handsResult = await achievementService.incrementProgress(userId, 'hands_100');
    if (handsResult.unlocked && handsResult.achievement) {
      result.triggeredAchievements.push(handsResult.achievement);
    }

    // Also check higher tier hand achievements
    const handsPlayedAchievements = await achievementService.checkHandsPlayed(
      userId,
      await this.getHandsPlayed(userId)
    );
    for (const ach of handsPlayedAchievements) {
      result.triggeredAchievements.push(ach);
    }

    // 2. If won, check win achievements against real cumulative wins (not hardcoded 0)
    if (handData.won) {
      const winState = await this.resolveCurrentWins(userId);
      const nextWins = winState.count + 1;
      const winsResult = await achievementService.checkWins(userId, nextWins);
      if (winState.ok) this.cacheUserWins(userId, nextWins);
      for (const ach of winsResult) {
        result.triggeredAchievements.push(ach);
      }
    }

    // 3. Royal Flush, Straight Flush and Four Of A Kind are not reported from
    //    here (2026-10-20): the database records them from the engine's own
    //    record of the hand that won each player a pot, horses alike
    //    (trg_hand_history_royal_flush_achievement, trg_hand_history_straight_flush_quads_achievements).

    // 4. Nothing is written here (2027-01-02). The server counts each hand it deals,
    //    and a browser role holds no write on player_stats.

    // 5. Announce unlocked achievements.
    //
    // 2026-08-20: this only sent a PUSH notification. The whole in-app
    // celebration layer — AchievementNotification, MilestoneToast (mounted
    // app-wide in App.tsx) and FriendActivityFeed — listens on the bus for
    // ACHIEVEMENT_UNLOCKED / MILESTONE_UNLOCKED, and NOTHING in the repo ever
    // emitted either one. Achievements unlocked invisibly mid-session; the only
    // way a player found out was a push notification on their phone or by going
    // to /achievements later. Every one of those components was built, mounted
    // and inert.
    //
    // Everything recorded from here is a badge the browser reports, and a
    // badge pays nothing (2026-10-19: only server-proved achievements carry a
    // reward - the Royal Flush is proved and paid from the engine's own hand
    // record, and announced by the server's notification).
    for (const ach of result.triggeredAchievements) {
      this.announce(userId, ach, 0);
    }

    // Daily Missions progress is recorded by the authoritative game server
    // after hand-history persistence; the browser never writes economy state.

    // 6. Bump any active 'hand_grinder' friend challenges (most hands wins).
    void Promise.resolve(
      supabase.rpc('fn_bump_friend_challenge_progress', {
        p_challenge_type: 'hand_grinder',
        p_amount: 1,
      })
    )
      .then(({ error }) => {
        if (error)
          console.debug('[AchievementTrigger] friend-challenge bump failed:', error.message);
      })
      .catch(() => {});

    return result;
  }

  /**
   * Celebrate an unlock in-app. AchievementNotification, MilestoneToast
   * (mounted app-wide in App.tsx) and FriendActivityFeed listen on the bus for
   * ACHIEVEMENT_UNLOCKED / MILESTONE_UNLOCKED (2026-08-20: nothing emitted
   * them, so unlocks happened invisibly). `diamonds` is what the server
   * credited, never an estimate.
   *
   * THE PUSH IS RAISED SERVER-SIDE (2026-08-30, issue #1498):
   * `trg_notify_achievement_unlocked` fires on the NULL to non-NULL transition
   * of `training_user_achievements.unlocked_at` and now carries the diamonds
   * paid. The browser has no write access to `notifications` or `push_outbox`,
   * and push-dispatch applies the consent gate. Nothing is needed here.
   */
  private announce(userId: string, ach: Achievement, diamonds: number): void {
    masterBus.emit('ACHIEVEMENT_UNLOCKED', {
      userId,
      achievementId: ach.id,
      name: ach.name,
      icon: ach.icon,
      rarity: ach.rarity,
      description: ach.description,
      ...(diamonds > 0 ? { diamondReward: diamonds } : {}),
    });
    // MilestoneToast is the app-wide surface; it reads title/description/icon.
    masterBus.emit('MILESTONE_UNLOCKED', {
      milestoneId: ach.id,
      userId,
      milestoneName: ach.name,
      description: ach.description,
      icon: ach.icon,
      ...(diamonds > 0 ? { rewardDiamonds: diamonds } : {}),
    });
  }

  /**
   * ─────────────────────────────────────────────────────────────────────────
   * LOGIN STREAKS — once a DAY, counted by the SERVER (2026-10-19)
   * ─────────────────────────────────────────────────────────────────────────
   * Supabase raises an auth event on INITIAL_SESSION, SIGNED_IN and
   * TOKEN_REFRESHED, so this runs many times a day. On 2026-08-29 it stopped
   * counting page loads (a reload farmed "Log in 7 days in a row"), but the
   * day was still decided here and written straight to
   * profiles.login_streak / last_login_date by the browser - so the streak
   * behind streak_30 (100 diamonds) and streak_100 (500) was a number the
   * player could type.
   *
   * fn_achievement_record_login now does the whole thing on the server clock
   * (UTC day): same day -> nothing; yesterday -> streak + 1; older -> 1. It
   * maintains the two columns itself (browsers no longer hold UPDATE on
   * them), records streak_7/30/100 at that streak, and pays the reward once
   * through award_diamonds_v2. This only announces what it reports.
   */
  async onLogin(userId: string): Promise<TriggerResult> {
    const result: TriggerResult = { triggeredAchievements: [], diamondsAwarded: 0 };

    let login: Awaited<ReturnType<typeof achievementService.recordLogin>>;
    try {
      login = await achievementService.recordLogin();
    } catch (e) {
      reportError(e, 'AchievementTriggerService.onLogin');
      return result;
    }

    for (const { achievement, diamondsAwarded } of login.unlocked) {
      result.triggeredAchievements.push(achievement);
      result.diamondsAwarded += diamondsAwarded;
      this.announce(userId, achievement, diamondsAwarded);
    }

    return result;
  }

  /**
   * The player's hands across every club, as the server counts them.
   *
   * `player_stats` is one row per (user_id, club_id), so this is a sum, never one row: asking for a
   * single row answered zero for the 963 of 1,310 players who had more than one (2026-09-05).
   * `hands_dealt` moves with each cash hand; `hands_played` also covers tournament hands and is
   * brought up to date hourly. Neither includes the other, so a club counts as its larger one.
   */
  private async getHandsPlayed(userId: string): Promise<number> {
    const { data: rows, error } = await supabase
      .from('player_stats')
      .select('hands_played, hands_dealt')
      .eq('user_id', userId);
    // A stats hiccup must not break a hand, but it is reported, not passed off as a zero.
    if (error) reportError(error, 'AchievementTriggerService.getUserStats');
    return (rows || []).reduce(
      (sum, row) => sum + Math.max(Number(row.hands_played) || 0, Number(row.hands_dealt) || 0),
      0
    );
  }
}

export const achievementTriggerService = new AchievementTriggerServiceClass();

/** Test-only reset for per-user session win caches. */
export function __resetAchievementTriggerCacheForTests(): void {
  achievementTriggerService.clearSessionCaches();
}

let achievementTriggerBusWired = false;
export function ensureAchievementTriggerBusInvalidators(): void {
  if (achievementTriggerBusWired) return;
  if (typeof masterBus?.subscribe !== 'function') return;
  achievementTriggerBusWired = true;
  masterBus.subscribe('AUTH_STATE_CHANGED', () => {
    achievementTriggerService.clearSessionCaches();
  });
}
queueMicrotask(ensureAchievementTriggerBusInvalidators);

export default achievementTriggerService;
