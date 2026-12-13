/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  PLAYER ACTIVITY FEED — Timeline of recent gamification events
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { useIsMounted } from '../../hooks/useIsMounted';
import { supabase } from '../../lib/supabase';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import './PlayerActivityFeed.css';
import { reportError } from '../../utils/errorReporter';

interface ActivityItem {
  id: string;
  icon: string;
  label: string;
  detail: string;
  time: string;
}

interface PlayerActivityFeedProps {
  userId: string;
}

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

export default function PlayerActivityFeed({ userId }: PlayerActivityFeedProps) {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const isMounted = useIsMounted();
  const reqSeqRef = useRef(0);

  const loadActivity = useCallback(async () => {
    if (!userId) {
      setItems([]);
      setLoadError(null);
      setLoading(false);
      return;
    }
    const seq = ++reqSeqRef.current;
    const isCurrent = () => isMounted.current && seq === reqSeqRef.current;
    setLoading(true);
    try {
      const achItems: ActivityItem[] = [];
      const chalItems: ActivityItem[] = [];
      const spinItems: ActivityItem[] = [];
      const rewardItems: ActivityItem[] = [];

      // Fetch recent achievements
      const { data: achievements, error: achError } = await supabase
        .from('training_user_achievements')
        .select('id, achievement_id, unlocked_at')
        .eq('user_id', userId)
        .not('unlocked_at', 'is', null)
        .order('unlocked_at', { ascending: false })
        .limit(5);

      if (achError) {
        reportError(achError, 'PlayerActivityFeed.achievements_load_error');
      } else if (achievements) {
        for (const a of achievements) {
          achItems.push({
            id: `ach-${a.id}`,
            icon: '★',
            label: 'Achievement Unlocked',
            detail: a.achievement_id
              .replace(/_/g, ' ')
              .replace(/\b\w/g, (c: string) => c.toUpperCase()),
            time: a.unlocked_at,
          });
        }
      }

      // Fetch recent daily challenge claims
      const { data: challenges, error: chalError } = await supabase
        .from('user_daily_challenges')
        .select('id, challenge_id, claimed, assigned_date')
        .eq('user_id', userId)
        .eq('claimed', true)
        .order('assigned_date', { ascending: false })
        .limit(5);

      if (chalError) {
        reportError(chalError, 'PlayerActivityFeed.challenges_load_error');
      } else if (challenges) {
        for (const c of challenges) {
          chalItems.push({
            id: `chal-${c.id}`,
            icon: '◎',
            label: 'Mission Completed',
            detail: c.challenge_id
              .replace(/_/g, ' ')
              .replace(/\b\w/g, (ch: string) => ch.toUpperCase()),
            time: c.assigned_date,
          });
        }
      }

      // Fetch recent wheel spins
      const { data: spins, error: spinsError } = await supabase
        .from('user_lucky_wheel_spins')
        .select('user_id, total_spins, last_spin_date')
        .eq('user_id', userId)
        .limit(1);

      if (spinsError) {
        reportError(spinsError, 'PlayerActivityFeed.spins_load_error');
      } else if (spins && spins.length > 0 && spins[0].last_spin_date) {
        spinItems.push({
          id: `spin-${spins[0].user_id}`,
          icon: '▦',
          label: 'Lucky Wheel Spin',
          detail: `${spins[0].total_spins} total spins`,
          time: spins[0].last_spin_date,
        });
      }

      // Fetch recent daily reward claims
      const { data: rewards, error: rewardsError } = await supabase
        .from('user_daily_rewards')
        .select('id, last_claim_date, current_streak')
        .eq('user_id', userId)
        .limit(1);

      if (rewardsError) {
        reportError(rewardsError, 'PlayerActivityFeed.rewards_load_error');
      } else if (rewards && rewards.length > 0 && rewards[0].last_claim_date) {
        rewardItems.push({
          id: `reward-${rewards[0].id}`,
          icon: '▲',
          label: 'Daily Login Reward',
          detail: `${rewards[0].current_streak}-day streak`,
          time: rewards[0].last_claim_date,
        });
      }

      if (!isCurrent()) return;

      if (achError && chalError && spinsError && rewardsError) {
        setLoadError('Could Not Refresh Recent Activity');
        return;
      }
      setLoadError(
        achError || chalError || spinsError || rewardsError
          ? 'Some Activity Could Not Be Refreshed'
          : null
      );

      if (isCurrent()) {
        setItems((prev) => {
          const merged = [
            ...(achError ? prev.filter((i) => i.id.startsWith('ach-')) : achItems),
            ...(chalError ? prev.filter((i) => i.id.startsWith('chal-')) : chalItems),
            ...(spinsError ? prev.filter((i) => i.id.startsWith('spin-')) : spinItems),
            ...(rewardsError ? prev.filter((i) => i.id.startsWith('reward-')) : rewardItems),
          ];
          merged.sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());
          return merged.slice(0, 10);
        });
      }
    } catch (err) {
      reportError(err, 'PlayerActivityFeed.load_error');
      if (isCurrent()) {
        setLoadError('Could Not Refresh Recent Activity');
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [userId, isMounted]);

  // Load on mount and when userId changes — clear previous user's items immediately
  useEffect(() => {
    reqSeqRef.current += 1;
    setItems([]);
    setLoadError(null);
    if (!userId) {
      setLoading(false);
      return;
    }
    void loadActivity();
    return () => {
      reqSeqRef.current += 1;
    };
  }, [userId, loadActivity]);

  // Auto-refresh when gamification events fire
  const debouncedRefresh = useCallback(() => {
    const timer = setTimeout(() => loadActivity(), 1500);
    return () => clearTimeout(timer);
  }, [loadActivity]);

  useMasterBusSubscription('MISSION_CLAIMED', debouncedRefresh);
  useMasterBusSubscription('DAILY_REWARD_CLAIMED', debouncedRefresh);
  useMasterBusSubscription('WHEEL_SPIN_RESULT', debouncedRefresh);

  if (loading) {
    return (
      <div className="paf-container">
        <h3 className="paf-title">Recent Activity</h3>
        <div className="paf-skeleton" />
        <div className="paf-skeleton" />
        <div className="paf-skeleton" />
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="paf-container">
        <h3 className="paf-title">Recent Activity</h3>
        {loadError ? (
          <p className="paf-error" role="alert">
            {loadError}
          </p>
        ) : (
          <p className="paf-empty">No Recent Activity Yet. Start Playing!</p>
        )}
      </div>
    );
  }

  return (
    <div className="paf-container">
      <h3 className="paf-title">Recent Activity</h3>
      {loadError && (
        <p className="paf-error" role="alert">
          {loadError}
        </p>
      )}
      <div className="paf-list">
        {items.map((item, i) => (
          <div key={item.id} className="paf-item" style={{ animationDelay: `${i * 60}ms` }}>
            <span className="paf-icon">{item.icon}</span>
            <div className="paf-content">
              <span className="paf-label">{item.label}</span>
              <span className="paf-detail">{item.detail}</span>
            </div>
            <span className="paf-time">{relativeTime(item.time)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
