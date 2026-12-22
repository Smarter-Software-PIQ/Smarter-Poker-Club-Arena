import { useCallback, useEffect, useRef, useState } from 'react';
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
import { freerollLine, openFreeroll, type FreerollRow } from '../../utils/freerollOffer';
import { titleCase } from '../../utils/titleCase';
import { withClubContext } from '../../utils/clubScopedPath';
import { applyClubScope } from '../../utils/clubScope';
import { BANKROLL_CHALLENGE } from '../../config/bankrollChallengeRules';
import {
  readClubPromoReady,
  readyOffers,
  recordOfferTap,
  type ClubPromoReady,
} from '../../lib/clubPromoReady';
import ReferralOwnerControls from './ReferralOwnerControls';
import ReferralProgress from './ReferralProgress';
import VerifyEmailOffer from './VerifyEmailOffer';

interface Props {
  clubId: string;
  userId: string;
  triviaHref: string | null;
  onInvite: () => void;
  tracked: boolean;
  onTournament: (id: string) => void;
}
/** The next few are the offer; the tournament lobby is the full schedule. */
const FREEROLLS_SHOWN = 5;
const FREEROLL_READ = 40;

const chips = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

async function freerolls(clubId: string): Promise<FreerollRow[]> {
  const club = await supabase.from('clubs').select('union_id').eq('id', clubId).maybeSingle();
  if (club.error || !club.data) throw new Error('Club Scope Unavailable');
  const query = supabase
    .from('tournaments')
    .select(
      'id,name,start_time,prize_pool,guaranteed_prize,buy_in_amount,buy_in_fee,status,current_players,max_players,is_private,is_vip_only,late_reg_mins,late_reg_levels,rebuy_levels,started_at,current_level,prize_pool_finalized,add_on_available,addon_from_start,addon_period_started_at,addon_period_ends_at'
    )
    .eq('buy_in_amount', 0)
    .eq('buy_in_fee', 0)
    .in('status', [
      'ANNOUNCED',
      'REGISTERING',
      'RUNNING',
      'STARTING_SOON',
      'LATE_REG',
      'LATE_REGISTRATION',
    ])
    .order('start_time')
    .limit(FREEROLL_READ);
  applyClubScope(query, { clubId, unionId: club.data.union_id });
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []).filter(openFreeroll).slice(0, FREEROLLS_SHOWN);
}

type Loaded = { ready: ClubPromoReady | null; events: FreerollRow[]; partial: boolean };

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
  const [data, setData] = useState<Loaded | null>(null);
  const [notice, setNotice] = useState('');
  const [claiming, setClaiming] = useState(false);
  const busy = useRef(false);
  const latest = useRef(0);

  /* A refresh never blanks the page: what is on screen stays until a newer
     answer replaces it, and a part that could not be read keeps its last
     verified answer. */
  const reload = useCallback(async () => {
    const request = ++latest.current;
    const [ready, events] = await Promise.allSettled([
      readClubPromoReady(clubId, userId, { fresh: true }),
      freerolls(clubId),
    ]);
    if (request !== latest.current) return;
    setData((held) => ({
      ready: ready.status === 'fulfilled' ? ready.value : (held?.ready ?? null),
      events: events.status === 'fulfilled' ? events.value : (held?.events ?? []),
      partial:
        ready.status === 'rejected' ||
        events.status === 'rejected' ||
        ready.value.failed.length > 0,
    }));
  }, [clubId, userId]);
  useVisibilityRefresh(reload);
  useEffect(() => {
    void reload();
    recordOfferTap(clubId, 'page');
    return () => {
      latest.current += 1;
    };
  }, [clubId, reload]);

  async function claim(id: string) {
    if (busy.current) return;
    busy.current = true;
    setClaiming(true);
    setNotice('Checking Your Reward');
    recordOfferTap(clubId, 'claim');
    try {
      const result = await supabase.rpc('fn_ca_promo_referral', {
        p_club_id: clubId,
        p_attribution_id: id,
      });
      if (result.error || result.data?.paid !== true) throw new Error('Unconfirmed');
      setNotice(
        result.data.replayed
          ? 'Reward Already Paid'
          : `${chips(data?.ready?.referral?.amount ?? 0)} Chips Added To Your Club Wallet`
      );
      masterBus.emit('BALANCE_UPDATED', { source: 'club_referral', clubId, userId });
    } catch {
      setNotice('Credit Unconfirmed. Check Your Wallet And Your Invites Below.');
    } finally {
      await reload();
      busy.current = false;
      setClaiming(false);
    }
  }

  const go = (name: string, to: string) => () => {
    recordOfferTap(clubId, name);
    navigate(to);
  };
  const copy =
    offer && vipSignupRowVisible({ offer, localVip })
      ? vipSignupRowCopy(offer, { native, variant: 'a' })
      : null;
  const path = '/clubs/' + clubId;
  const ready = data?.ready ?? null;
  const referral = ready?.referral ?? null;
  const waiting = ready ? readyOffers(ready, IS_NATIVE_BUILD) : [];
  const amount = chips(referral?.amount ?? 0);

  return (
    <>
      {(notice || !data || waiting.length > 0) && (
        <section
          className="arena-case arena-ops-case club-offers-list"
          aria-label="Ready For You"
          aria-busy={!data || undefined}
        >
          <h2 className="arena-section-title">
            Ready For You {waiting.length > 0 && <small>{waiting.length}</small>}
          </h2>
          {notice && <div role="status">{notice}</div>}
          {!data && <div role="status">Checking Available Rewards</div>}
          {referral?.claim && (
            <button
              type="button"
              disabled={claiming}
              onClick={() => referral.claim && void claim(referral.claim)}
            >
              Claim {amount} Chips<small>Verified Friend Referral</small>
            </button>
          )}
          {waiting.includes('welcome_spin') && (
            <button type="button" onClick={go('welcome_spin', path + '/wheel')}>
              Free Diamond Spin<small>Use Your One-Time Welcome Spin</small>
            </button>
          )}
          {waiting.includes('bonus_spin') && (
            <button type="button" onClick={go('bonus_spin', path + '/wheel?spin=daily-bonus')}>
              Free Bonus Spin<small>Use Your Daily Bonus Ticket</small>
            </button>
          )}
          {waiting.includes('verify_phone') && (
            <a
              href={
                '/hub/verify-phone?next=' +
                encodeURIComponent(window.location.pathname + window.location.search)
              }
              onClick={() => recordOfferTap(clubId, 'verify_phone')}
            >
              Verify Your Phone<small>Get 500 Diamonds</small>
            </a>
          )}
          {waiting.includes('verify_email') && (
            <VerifyEmailOffer onSent={() => recordOfferTap(clubId, 'verify_email')} />
          )}
        </section>
      )}

      <section
        className="arena-case arena-ops-case club-offers-list"
        aria-label="More Ways To Earn"
      >
        <h2 className="arena-section-title">More Ways To Earn</h2>
        {copy && offer && offer.state !== 'update_card' && (
          <button type="button" onClick={go('vip', VIP_MEMBERSHIP_PURCHASE_PATH)}>
            {copy.label}
            <small>
              {offer.state === 'intro' && !native
                ? VIP_INTRO_PRICE_LINE
                : [copy.pill, copy.line].filter(Boolean).join(' · ')}
            </small>
          </button>
        )}
        {tracked && referral?.offered && (
          <button
            type="button"
            onClick={() => {
              recordOfferTap(clubId, 'refer');
              onInvite();
            }}
          >
            Refer A Friend
            <small>
              Get {amount} Chips When A New Friend Signs Up With Your Link, Verifies Their Phone And
              Email, And Opens Club Arena On Their Own Device. Paid Automatically
              {referral.playThrough
                ? `, With A ${chips(referral.playThrough)}x Play Through In Fees.`
                : '.'}{' '}
              Up To {chips(referral.monthlyLimit)} Friends A Month.
            </small>
          </button>
        )}
        {referral && <ReferralProgress referral={referral} />}
        {data?.events.map((t) => (
          <button
            type="button"
            key={t.id}
            onClick={() => {
              recordOfferTap(clubId, 'freeroll');
              onTournament(t.id);
            }}
          >
            {titleCase(t.name)}
            <small>{freerollLine(t)}</small>
          </button>
        ))}
        {triviaHref && (
          <a href={triviaHref} onClick={() => recordOfferTap(clubId, 'trivia')}>
            Club Trivia Freerolls<small>Private 5-Minute Games</small>
          </a>
        )}
        <button type="button" onClick={go('daily_bonus', withClubContext('/bonuses', clubId))}>
          Daily Bonus
          <small>Claim Your Daily Streak Reward, Milestone Chests And 10-Day Bonus Spin</small>
        </button>
        <button type="button" onClick={go('challenges', withClubContext('/challenges', clubId))}>
          Daily Challenges
          <small>Complete Daily, Weekly And Monthly Missions For Rewards</small>
        </button>
        {ready?.bankrollChallenge && (
          <button
            type="button"
            onClick={go('bankroll_challenge', withClubContext('/bankroll-challenge', clubId))}
          >
            {BANKROLL_CHALLENGE.startAmount} To 1K Bankroll Challenge
            <small>
              Turn {BANKROLL_CHALLENGE.startAmount} Signup Chips Into{' '}
              {BANKROLL_CHALLENGE.targetAmount.toLocaleString()} Within{' '}
              {BANKROLL_CHALLENGE.timeLimitDays} Days For A{' '}
              {BANKROLL_CHALLENGE.bonusAmount.toLocaleString()} Chip Bonus
            </small>
          </button>
        )}
        <button type="button" onClick={go('jackpot', path + '/jackpot')}>
          Bad Beat Jackpot
          <small>View Live Jackpot Pool, Qualifying Hands And Recent Winners</small>
        </button>
        <button type="button" onClick={go('rakeback', withClubContext('/rakeback', clubId))}>
          Weekly Rakeback
          <small>Track And Claim Your Weekly Rakeback Rewards</small>
        </button>
        <button
          type="button"
          onClick={go('achievements', withClubContext('/achievements', clubId))}
        >
          Achievements &amp; Badges
          <small>Unlock Milestone Badges, Streaks And Rewards</small>
        </button>
        <button type="button" onClick={go('leaderboards', withClubContext('/leaderboard', clubId))}>
          Leaderboards
          <small>Compete In Club And Arena Rankings</small>
        </button>
        {data?.partial && (
          <div className="club-offers-retry">
            Some Offers Could Not Be Checked
            <button type="button" onClick={() => void reload()}>
              Try Again
            </button>
          </div>
        )}
      </section>
      <ReferralOwnerControls onSaved={() => void reload()} />
    </>
  );
}
