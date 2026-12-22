import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import { IS_NATIVE_BUILD } from '../../lib/appBase';
import { useVipMenuOffer } from '../../hooks/useVipMenuOffer';
import { vipSignupRowCopy, vipSignupRowVisible } from '../../lib/vipMenuOffer';
import {
  VIP_MEMBERSHIP_PURCHASE_PATH,
  VIP_INTRO_PRICE_LINE,
} from '../../hooks/useVipIntroEligibility';
import { usesInAppStorefront } from '../../utils/hubMarketplace';
import { useVisibilityRefresh } from '../../hooks/useVisibilityRefresh';
import {
  tournamentEntryWindowOpen,
  type TournamentEntryWindowRow,
} from '../../utils/tournamentEntryWindow';
import { titleCase } from '../../utils/titleCase';
import { withClubContext } from '../../utils/clubScopedPath';
import { applyClubScope } from '../../utils/clubScope';
import { BANKROLL_CHALLENGE } from '../../config/bankrollChallengeRules';

interface EventRow extends TournamentEntryWindowRow {
  id: string;
  name: string;
  buy_in_amount: number;
  buy_in_fee: number;
  current_players: number;
  max_players: number | null;
  is_private?: boolean | null;
  is_vip_only?: boolean | null;
}
interface Props {
  clubId: string;
  userId: string;
  triviaHref: string | null;
  onInvite: () => void;
  tracked: boolean;
  onTournament: (id: string) => void;
}
export function openFreeroll(t: EventRow) {
  return (
    !t.is_private &&
    t.buy_in_amount === 0 &&
    t.buy_in_fee === 0 &&
    (!t.max_players || t.current_players < t.max_players) &&
    (['ANNOUNCED', 'REGISTERING', 'STARTING_SOON'].includes(String(t.status).toUpperCase()) ||
      tournamentEntryWindowOpen(t, Date.now()))
  );
}

async function freerolls(clubId: string): Promise<EventRow[]> {
  const club = await supabase.from('clubs').select('union_id').eq('id', clubId).maybeSingle();
  if (club.error || !club.data) throw new Error('Club Scope Unavailable');
  const query = supabase
    .from('tournaments')
    .select(
      'id,name,buy_in_amount,buy_in_fee,status,current_players,max_players,is_private,is_vip_only,late_reg_mins,late_reg_levels,rebuy_levels,started_at,current_level,prize_pool_finalized,add_on_available,addon_from_start,addon_period_started_at,addon_period_ends_at'
    )
    .eq('buy_in_amount', 0)
    .eq('buy_in_fee', 0)
    .in('status', ['REGISTERING', 'RUNNING', 'STARTING_SOON', 'LATE_REG', 'LATE_REGISTRATION'])
    .order('start_time');
  applyClubScope(query, { clubId, unionId: club.data.union_id });
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).filter(openFreeroll);
}

async function offers(clubId: string, userId: string) {
  const wheel = import('../../services/DiamondWheelService').then((m) => m.default);
  const [profile, referral, state, welcome, bonus, events] = await Promise.allSettled([
    IS_NATIVE_BUILD
      ? null
      : supabase.from('profiles').select('phone_verified').eq('id', userId).maybeSingle(),
    supabase.rpc('fn_ca_promo_referral', { p_club_id: clubId, p_attribution_id: null }),
    wheel.then((w) => w.getStateV2(clubId)),
    wheel.then((w) => w.welcomeState(clubId)),
    wheel.then((w) => w.dailyBonusState(clubId)),
    freerolls(clubId),
  ]);
  const quote = state.status === 'fulfilled' ? state.value : null;
  const free = welcome.status === 'fulfilled' ? welcome.value : null;
  const daily = bonus.status === 'fulfilled' ? bonus.value : null;
  const invite =
    referral.status === 'fulfilled' && !referral.value.error ? referral.value.data : null;
  const phone =
    profile.status === 'fulfilled' && !profile.value?.error ? profile.value?.data : null;
  return {
    events: events.status === 'fulfilled' ? events.value : [],
    partial:
      events.status === 'rejected' ||
      (!IS_NATIVE_BUILD && !phone) ||
      !invite ||
      !quote ||
      !daily ||
      !free,
    phone: phone && phone.phone_verified !== true,
    referral: invite?.offered === true,
    claim: invite?.offered === true && typeof invite.claim === 'string' ? invite.claim : null,
    welcome:
      quote?.available &&
      free?.ok &&
      free.enabled &&
      !free.used &&
      (quote.welcome?.available ?? free.available),
    daily: quote?.available && daily?.available && daily.ticket_count > 0,
  };
}

export default function ClubPromotions({
  clubId,
  userId,
  onInvite,
  triviaHref,
  tracked,
  onTournament,
}: Props) {
  const navigate = useNavigate();
  const { offer, localVip } = useVipMenuOffer(userId, true);
  const native = usesInAppStorefront();
  const [data, setData] = useState<Awaited<ReturnType<typeof offers>> | null>(null);
  const [revision, refresh] = useState(0);
  const [notice, setNotice] = useState('');
  const busy = useRef(false);
  const reload = () => {
    setData(null);
    refresh((n) => n + 1);
  };
  useVisibilityRefresh(reload);
  useEffect(() => {
    let live = true;
    void offers(clubId, userId).then((result) => {
      if (live) setData(result);
    });
    return () => {
      live = false;
    };
  }, [clubId, userId, revision]);
  async function claim(id: string) {
    if (busy.current) return;
    busy.current = true;
    setNotice('Checking Your Reward');
    setData(null);
    try {
      const result = await supabase.rpc('fn_ca_promo_referral', {
        p_club_id: clubId,
        p_attribution_id: id,
      });
      if (result.error || result.data?.paid !== true) throw new Error('Unconfirmed');
      setNotice(
        result.data.replayed ? 'Reward Already Claimed' : '10 Chips Added To Your Club Wallet'
      );
      masterBus.emit('BALANCE_UPDATED', { source: 'club_referral', clubId, userId });
    } catch {
      setNotice('Credit Unconfirmed. Check Your Wallet And Available Rewards.');
    } finally {
      busy.current = false;
      reload();
    }
  }
  const copy =
    offer && vipSignupRowVisible({ offer, localVip })
      ? vipSignupRowCopy(offer, { native, variant: 'a' })
      : null;
  const path = '/clubs/' + clubId;
  return (
    <section className="arena-case arena-ops-case club-offers-list" aria-label="Club Promotions">
      <h2 className="arena-section-title">Member Rewards</h2>
      {notice && <div role="status">{notice}</div>}
      {!data && <div role="status">Checking Available Rewards</div>}
      {data?.partial && (
        <button type="button" onClick={reload}>
          Retry Unavailable Offers
        </button>
      )}
      {data?.claim && (
        <button type="button" disabled={busy.current} onClick={() => void claim(data.claim)}>
          Claim 10 Chips<small>Verified Friend Referral</small>
        </button>
      )}
      {data?.welcome && (
        <button type="button" onClick={() => navigate(path + '/wheel')}>
          Free Diamond Spin<small>Use Your One-Time Welcome Spin</small>
        </button>
      )}
      {data?.daily && (
        <button type="button" onClick={() => navigate(path + '/wheel?spin=daily-bonus')}>
          Free Bonus Spin<small>Use Your Daily Bonus Ticket</small>
        </button>
      )}
      {data?.phone && (
        <a
          href={
            '/hub/verify-phone?next=' +
            encodeURIComponent(window.location.pathname + window.location.search)
          }
        >
          Verify Your Phone<small>Get 500 Diamonds</small>
        </a>
      )}
      {copy && offer && offer.state !== 'update_card' && (
        <button type="button" onClick={() => navigate(VIP_MEMBERSHIP_PURCHASE_PATH)}>
          {copy.label}
          <small>
            {offer.state === 'intro' && !native
              ? VIP_INTRO_PRICE_LINE
              : [copy.pill, copy.line].filter(Boolean).join(' · ')}
          </small>
        </button>
      )}
      {tracked && data?.referral && (
        <button type="button" onClick={onInvite}>
          Refer A Friend
          <small>
            Earn 10 Chips When A New Friend Signs Up Through Your Club Link And Verifies Their Email
            And Phone. Claim Here After They Open Club Arena On Their Own Device. One Reward Per
            Person, Phone And Device.
          </small>
        </button>
      )}
      {data?.events.map((t) => (
        <button type="button" key={t.id} onClick={() => onTournament(t.id)}>
          {titleCase(t.name)}
          <small>{t.is_vip_only ? 'VIP Freeroll' : 'Freeroll'} · View Tournament</small>
        </button>
      ))}
      {triviaHref && (
        <a href={triviaHref}>
          Club Trivia Freerolls<small>Private 5-Minute Games</small>
        </a>
      )}
      <button type="button" onClick={() => navigate(withClubContext('/bonuses', clubId))}>
        Daily Bonus
        <small>Claim Your Daily Streak Reward, Milestone Chests And 10-Day Bonus Spin</small>
      </button>
      <button type="button" onClick={() => navigate(withClubContext('/challenges', clubId))}>
        Daily Challenges
        <small>Complete Daily, Weekly And Monthly Missions For Rewards</small>
      </button>
      <button
        type="button"
        onClick={() => navigate(withClubContext('/bankroll-challenge', clubId))}
      >
        {BANKROLL_CHALLENGE.startAmount} To 1K Bankroll Challenge
        <small>
          Turn {BANKROLL_CHALLENGE.startAmount} Signup Chips Into{' '}
          {BANKROLL_CHALLENGE.targetAmount.toLocaleString()} Within{' '}
          {BANKROLL_CHALLENGE.timeLimitDays} Days For A{' '}
          {BANKROLL_CHALLENGE.bonusAmount.toLocaleString()} Chip Bonus
        </small>
      </button>
      <button type="button" onClick={() => navigate(path + '/jackpot')}>
        Bad Beat Jackpot
        <small>View Live Jackpot Pool, Qualifying Hands And Recent Winners</small>
      </button>
      <button type="button" onClick={() => navigate(withClubContext('/rakeback', clubId))}>
        Weekly Rakeback
        <small>Track And Claim Your Weekly Rakeback Rewards</small>
      </button>
      <button type="button" onClick={() => navigate(withClubContext('/achievements', clubId))}>
        Achievements &amp; Badges
        <small>Unlock Milestone Badges, Streaks And Rewards</small>
      </button>
      <button type="button" onClick={() => navigate(withClubContext('/leaderboard', clubId))}>
        Leaderboards
        <small>Compete In Club And Arena Rankings</small>
      </button>
    </section>
  );
}
