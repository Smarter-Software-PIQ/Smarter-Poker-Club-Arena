import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { watchBbjPool } from '../lib/bbjPoolFeed';
import { getRakebackReadiness } from '../utils/rakebackReadiness';

/** What is true for this player right now, one figure to a card. A figure that
 *  could not be read is absent: a card without a number, never a zero. */
export type PromoNumbers = Partial<
  Record<'jackpot' | 'rakeback' | 'leaderboards' | 'challenges' | 'bankroll_challenge', string>
>;

const exact = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
const whole = (n: number) => Math.round(n).toLocaleString('en-US');

export async function readPromoNumbers(clubId: string, userId: string): Promise<PromoNumbers> {
  const [rank, missions, rakeback, bankroll] = await Promise.allSettled([
    import('../services/LeaderboardService').then((m) =>
      m.default.getUserRank(userId, clubId, 'profit', 'weekly')
    ),
    import('../services/DailyChallengeService').then((m) => m.default.getDashboard(userId)),
    supabase
      .from('rakeback_periods')
      .select('id, club_id, period_end, rakeback_earned, status')
      .eq('user_id', userId)
      .eq('club_id', clubId)
      .eq('status', 'pending')
      .limit(12),
    supabase.rpc('fn_bankroll_challenge_my_status'),
  ]);
  const numbers: PromoNumbers = {};
  if (rank.status === 'fulfilled' && rank.value && rank.value.rank > 0) {
    numbers.leaderboards = `You Are #${whole(rank.value.rank)} Of ${whole(rank.value.total)} By Profit This Week`;
  }
  if (missions.status === 'fulfilled') {
    const today = missions.value.missions.filter((m) => m.tier === 'daily');
    const done = today.filter((m) => m.completed).length;
    const waiting = missions.value.missions.filter((m) => m.completed && !m.claimed).length;
    if (today.length > 0) {
      numbers.challenges =
        `${done} Of ${today.length} Done Today` +
        (waiting > 0 ? `, ${waiting} ${waiting === 1 ? 'Reward' : 'Rewards'} To Claim` : '');
    }
  }
  if (rakeback.status === 'fulfilled' && !rakeback.value.error) {
    const { readyAmount, pendingAmount } = getRakebackReadiness(
      rakeback.value.data ?? [],
      Date.now()
    );
    const earned = readyAmount + pendingAmount;
    if (earned >= 0.01) numbers.rakeback = `${exact(earned)} Chips Earned, Not Paid Yet`;
  }
  if (bankroll.status === 'fulfilled' && !bankroll.value.error) {
    const run = bankroll.value.data as {
      enrolled?: boolean;
      status?: string;
      wallet_balance?: number;
      on_table?: number;
      target_amount?: number;
    } | null;
    if (run?.enrolled && run.status === 'active' && run.target_amount) {
      const held = Number(run.wallet_balance ?? 0) + Number(run.on_table ?? 0);
      numbers.bankroll_challenge = `You Have ${exact(held)} Of ${whole(run.target_amount)}`;
    }
  }
  return numbers;
}

/** The jackpot follows the one shared pool feed; the rest are read with the page. */
export function useClubPromoNumbers(clubId: string, userId: string, round: number): PromoNumbers {
  const [mine, setMine] = useState<PromoNumbers>({});
  const [jackpot, setJackpot] = useState<string>();
  useEffect(() => {
    let current = true;
    void readPromoNumbers(clubId, userId).then((next) => current && setMine(next));
    return () => {
      current = false;
    };
  }, [clubId, userId, round]);
  useEffect(
    () =>
      watchBbjPool(clubId, ({ mainBalance }) => {
        if (mainBalance > 0) setJackpot(`${exact(mainBalance)} Chips Right Now`);
      }),
    [clubId]
  );
  return jackpot ? { ...mine, jackpot } : mine;
}
