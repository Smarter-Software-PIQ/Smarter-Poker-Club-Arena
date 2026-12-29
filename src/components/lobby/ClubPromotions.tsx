import { DepositBadge, UnreadDepositBadge } from './DepositBadge';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { masterBus } from '../../core/MasterBus';
import { IS_NATIVE_BUILD, webAppUrl } from '../../lib/appBase';
import { useVipMenuOffer } from '../../hooks/useVipMenuOffer';
import { vipDollarOfferOpen, vipSignupRowCopy, vipSignupRowVisible } from '../../lib/vipMenuOffer';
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
  claimNotice,
  readClubPromoReady,
  readyOffers,
  readyRewardCount,
  recordCampaignOpened,
  recordOfferTap,
  referLine,
  type ClubPromoReady,
} from '../../lib/clubPromoReady';
import ReferralOwnerControls from './ReferralOwnerControls';
import ReferralProgress from './ReferralProgress';
import VerifyEmailOffer from './VerifyEmailOffer';
import { checkClubReferralUnverified } from '../../services/ClubReferralRakeService';
import PromoArt from './PromoArt';
import PromoCampaignCard from './PromoCampaignCard';
import PromoEngine from './PromoEngine';
import { DepositRequestsPanel, PromoResultsPanel, RecentPayouts } from './PromoHostPanels';
import PromoDepositSetup from './PromoDepositSetup';
import {
  campaignIsReady,
  campaignLeads,
  campaignName,
  campaignShows,
  claimWords,
  phoneWords,
  type PromoCampaign,
} from '../../lib/promoCampaigns';
import { freeBuyBanner, promoBannerUrl, promoIconUrl, showFallbackArt } from '../../lib/promoArt';
import {
  NO_TASKS,
  newerTasks,
  taskWords,
  isFeaturedPlayerSurvey,
  readPlayerTasks,
  type EarnFeedState,
  type EarnOffer,
} from '../../lib/earnDiamondsFeed';
import MicroTasksDoor from './MicroTasksDoor';
import MicroTasksSection from './MicroTasksSection';
import PromoSearch, { type PromoFind } from './PromoSearch';
import ClubBBJModal from '../bbj/ClubBBJModal';
import { useClubPromoNumbers, type PromoNumbers } from '../../hooks/useClubPromoNumbers';
import './ClubPromotions.css';

interface Props {
  clubId: string;
  userId: string;
  triviaHref: string | null;
  onInvite: () => void;
  tracked: boolean;
  onTournament: (id: string) => void;
  /** How many cards each view shows: open now, still to open, and micro tasks (null: not read). */
  onSummary?: (summary: { active: number; upcoming: number; micro: number | null }) => void;
  /** Which pill the page has lit: what can be taken now, the free events still
   *  to start, the micro tasks, or everything. */
  announcedPanel?: ReactElement | false;
  diamondSpins?: ReactElement;
  view?: PromoView;
  /** Lights another pill: the Micro Tasks door opens the Micro Tasks view. */
  onView?: (view: PromoView) => void;
  /** One task the address asked for, by its offer id. */
  openTask?: string | null;
  onOpenedTask?: () => void;
  /** The club's announced offers listed under these, so the page's search finds them too. */
  announced?: readonly { id: string; title: string }[];
  /** The player's Poker Alias, written into the text they send to make a deposit. */
  pokerAlias?: string | null;
}
export type PromoView = 'active' | 'upcoming' | 'micro' | 'all';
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

type Loaded = {
  ready: ClubPromoReady | null;
  events: FreerollRow[];
  partial: boolean;
  feed: EarnFeedState;
};

// Never reuse a previous account's receipt, host number or cached offer on a failed refresh.
export default function ClubPromotions(props: Props) {
  return <PromotionsPanel key={props.userId + ':' + props.clubId} {...props} />;
}

function PromotionsPanel({
  clubId,
  userId,
  onInvite,
  triviaHref,
  tracked,
  onTournament,
  onSummary,
  diamondSpins,
  announcedPanel,
  view = 'all',
  onView,
  openTask = null,
  onOpenedTask,
  pokerAlias,
  announced = [],
}: Props) {
  const navigate = useNavigate();
  const { offer, localVip } = useVipMenuOffer(userId, true);
  const native = usesInAppStorefront();
  const [data, setData] = useState<Loaded | null>(null);
  const [selectedSurvey, setSelectedSurvey] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [round, setRound] = useState(1);
  const [ownerUnread, setOwnerUnread] = useState(false);
  const [engineUnread, setEngineUnread] = useState(false);
  const [showBBJInfo, setShowBBJInfo] = useState(false);
  const [hostUnread, setHostUnread] = useState(false);
  const [asksUnread, setAsksUnread] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [resultsUnread, setResultsUnread] = useState(false);
  /* THE OWNER'S TOOLS HAVE THEIR OWN SIDE (Dan, 2026-12-24). They sat in the
     middle and at the foot of a player's page. The server decides who has any. */
  const [allowed, setAllowed] = useState({ host: false, engine: false, referral: false });
  const allow = useRef({
    host: (yes: boolean) => setAllowed((a) => (a.host === yes ? a : { ...a, host: yes })),
    engine: (yes: boolean) => setAllowed((a) => (a.engine === yes ? a : { ...a, engine: yes })),
    referral: (yes: boolean) =>
      setAllowed((a) => (a.referral === yes ? a : { ...a, referral: yes })),
  }).current;
  const [tools, setTools] = useState(false);
  const hasTools = allowed.host || allowed.engine || allowed.referral;
  const showTools = tools && hasTools;
  const [query, setQuery] = useState('');
  /** The card a search result was pressed for, until it is on screen. */
  const [sought, setSought] = useState<string | null>(null);
  const hostSwitch = useRef<HTMLElement>(null);
  const busy = useRef(false);
  const latest = useRef(0);

  /* A refresh never blanks the page: what is on screen stays until a newer
     answer replaces it, and a part that could not be read keeps its last
     verified answer. */
  const reload = useCallback(async () => {
    const request = ++latest.current;
    setRound(request);
    const [ready, events, feed] = await Promise.allSettled([
      readClubPromoReady(clubId, userId, { fresh: true }),
      freerolls(clubId),
      readPlayerTasks(userId),
    ]);
    if (request !== latest.current) return;
    setData((held) => ({
      ready: ready.status === 'fulfilled' ? ready.value : (held?.ready ?? null),
      events: events.status === 'fulfilled' ? events.value : (held?.events ?? []),
      feed:
        feed.status === 'fulfilled'
          ? newerTasks(held?.feed, feed.value)
          : (held?.feed ?? {
              ...NO_TASKS,
              status: 'error',
              error: 'Micro Tasks Could Not Be Loaded',
            }),
      partial:
        ready.status === 'rejected' ||
        events.status === 'rejected' ||
        (ready.status === 'fulfilled' && ready.value.failed.length > 0) ||
        feed.status === 'rejected' ||
        (feed.status === 'fulfilled' &&
          (feed.value.status === 'error' || feed.value.tasksUnread === true)),
    }));
  }, [clubId, userId]);
  /* A task being waited on asks every minute, so it re-reads the tasks alone. */
  const reloadTasks = useCallback(async () => {
    const request = latest.current;
    // Not read this time: the tasks on screen stay.
    const feed = await readPlayerTasks(userId).catch(() => null);
    // A full reload that started since then has the newer answer.
    if (!feed || feed.status === 'error' || request !== latest.current) return;
    setData((held) => (held ? { ...held, feed: newerTasks(held.feed, feed) } : held));
  }, [userId]);
  useVisibilityRefresh(reload);
  useEffect(() => {
    void reload();
    recordOfferTap(clubId, 'page');
    void checkClubReferralUnverified(clubId);
    return () => {
      latest.current += 1;
    };
  }, [clubId, reload]);

  // What was typed belongs to the view it was typed in.
  const viewSeen = useRef(view);
  useEffect(() => {
    if (viewSeen.current === 'micro' && view !== 'micro') setQuery('');
    viewSeen.current = view;
  }, [view]);
  /* A result goes to its card: in this view if it is here, in All Offers if not. */
  useEffect(() => {
    if (!sought) return;
    const found = Array.from(document.querySelectorAll<HTMLElement>('[data-find]')).find(
      (el) => el.dataset.find === sought
    );
    if (!found && view !== 'all' && onView) {
      onView('all');
      return;
    }
    setSought(null);
    if (!found) return;
    found.scrollIntoView?.({ block: 'center' });
    const press = found.matches('a, button') ? found : found.querySelector('a, button');
    (press as HTMLElement | null)?.focus({ preventScroll: true });
  }, [sought, view, onView]);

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
      if (result.error) throw result.error;
      const answer = claimNotice(result.data);
      setNotice(answer.words);
      if (answer.paid) {
        masterBus.emit('BALANCE_UPDATED', { source: 'club_referral', clubId, userId });
      }
    } catch {
      setNotice(claimNotice(null).words);
    } finally {
      await reload();
      busy.current = false;
      setClaiming(false);
    }
  }

  async function claimCampaign(c: PromoCampaign, proof?: string): Promise<boolean> {
    if (busy.current) return false;
    busy.current = true;
    setClaiming(true);
    setNotice(proof ? 'Sending Your Task' : 'Checking Your Reward');
    recordOfferTap(clubId, 'claim');
    let taken = false;
    try {
      const { data: answer, error } = await supabase.rpc('fn_club_promo_claim', {
        p_club_id: clubId,
        p_campaign_id: c.id,
        p_proof: proof ?? null,
      });
      if (error) throw error;
      const said = claimWords(answer);
      setNotice(said.words);
      taken = said.paid || answer?.state === 'pending';
      if (said.paid) masterBus.emit('BALANCE_UPDATED', { source: 'club_promo', clubId, userId });
    } catch {
      // A lost answer may still have paid: the claim is once only, so asking again is safe.
      setNotice(claimWords(null).words);
    } finally {
      await reload();
      busy.current = false;
      setClaiming(false);
    }
    return taken;
  }

  const numbers = useClubPromoNumbers(clubId, userId, round);
  const live = (key: keyof PromoNumbers) =>
    numbers[key] ? <b className="promo-card__live">{numbers[key]}</b> : null;

  const go = (name: string, to: string) => () => {
    recordOfferTap(clubId, name);
    navigate(to);
  };
  /* THE VIP CARD IS THE $1 FIRST MONTH AND NOTHING ELSE (Dan, 2026-12-25): shown
     to an account that does not have it, gone for good once it was used. The
     server decides both; a later price is not a promotion and has no card. */
  const copy =
    offer && vipDollarOfferOpen(offer) && vipSignupRowVisible({ offer, localVip })
      ? vipSignupRowCopy(offer, { native, variant: 'a' })
      : null;
  const path = '/clubs/' + clubId;
  const ready = data?.ready ?? null;
  const referral = ready?.referral ?? null;
  const waiting = ready ? readyOffers(ready, IS_NATIVE_BUILD) : [];
  const count = ready ? readyRewardCount(ready, IS_NATIVE_BUILD) : 0;
  // Verify Your Phone leads the page, above this list, so it is not counted in it.
  const phoneFirst = waiting.includes('verify_phone') ? 1 : 0;
  const readyHere = waiting.length - phoneFirst;
  const countHere = count - phoneFirst;
  const amount = chips(referral?.amount ?? 0);
  const eventCount = data?.events.length ?? 0;
  const showNow = view === 'all' || view === 'active';
  const showEvents = view === 'all' || view === 'upcoming';
  // The app stores do not allow paid tasks on other sites, so those stay on the web.
  const campaigns = (ready?.campaigns ?? [])
    .filter(campaignShows)
    .filter((c) => c.kind !== 'micro_task' || !IS_NATIVE_BUILD);
  const lead = campaigns.filter(campaignLeads);
  const tasks = campaigns.filter((c) => c.kind === 'micro_task');
  const feed = data?.feed ?? NO_TASKS;
  const feedOffers = feed.offers;
  const microCount = tasks.length + feedOffers.length;
  // Tasks that could not be read are not zero tasks.
  const tasksUnread = microCount === 0 && (feed.status === 'error' || feed.tasksUnread === true);
  const others = campaigns.filter((c) => !lead.includes(c) && !tasks.includes(c));
  const claimable = others.filter(campaignIsReady);
  const openNow = others.filter((c) => c.state !== 'soon' && !campaignIsReady(c));
  const opening = others.filter((c) => c.state === 'soon');
  const upcoming = eventCount + opening.length;
  const card = (c: PromoCampaign) => (
    <PromoCampaignCard
      key={c.id}
      campaign={c}
      clubId={clubId}
      busy={claiming}
      onClaim={claimCampaign}
      onOpenBBJ={() => {
        recordOfferTap(clubId, 'jackpot');
        setShowBBJInfo(true);
      }}
      onOpened={() => recordCampaignOpened(clubId, c.id)}
      onText={() => {
        // A computer with no messages app does nothing at all with the link.
        if (c.contactPhone)
          setNotice(
            `If Your Messages Did Not Open, Text ${phoneWords(c.contactPhone)} From Your Phone`
          );
      }}
      pokerAlias={pokerAlias}
      onSetup={() => {
        setTools(true);
        // The panel is mounted but hidden until the tools side is drawn.
        requestAnimationFrame(() => {
          hostSwitch.current?.scrollIntoView({ block: 'center' });
          hostSwitch.current?.querySelector('input')?.focus({ preventScroll: true });
        });
      }}
    />
  );
  /* Our own survey, while the feed still offers it: a finished one is not listed. */
  const survey = feedOffers.find((o) => o.featured && isFeaturedPlayerSurvey(o)) ?? null;

  // Staff can share an invitation. The club's chip bonus is for players.
  const staffInvite = referral?.closed === 'players_only';
  const showInvite = staffInvite || (tracked && referral?.offered);
  const receipt =
    !survey &&
    staffInvite &&
    feed.completedOffers.find(
      (entry) =>
        entry.id === 'smarterpoker:player-survey' &&
        entry.provider === 'smarterpoker' &&
        entry.status === 'credited' &&
        (!entry.stage || entry.stage === 'paid') &&
        entry.payoutDiamonds > 0
    );
  const openSurvey = (task: EarnOffer) => {
    setSelectedSurvey(task.id);
    onView?.('micro');
  };
  const vipCard = copy && offer && (
    <button
      key="vip"
      data-find="vip"
      type="button"
      className="promo-card"
      data-action="View"
      onClick={() => {
        recordOfferTap(clubId, 'vip');
        if (native) return navigate(VIP_MEMBERSHIP_PURCHASE_PATH);
        const lobby = new URL(webAppUrl('/clubs/' + encodeURIComponent(clubId) + '/lobby'))
          .pathname;
        window.location.assign('/hub/vip-membership/monthly?next=' + encodeURIComponent(lobby));
      }}
    >
      <PromoArt banner="header" icon="claim-reward" />
      <span className="promo-card__name">{copy.label}</span>
      <small>
        {offer.state === 'intro' && !native
          ? VIP_INTRO_PRICE_LINE
          : [copy.pill, copy.line].filter(Boolean).join(' · ')}
      </small>
    </button>
  );
  const inviteCard = showInvite && referral && (
    <button
      key="refer"
      data-find="refer"
      type="button"
      className="promo-card"
      data-action="Invite"
      onClick={() => {
        recordOfferTap(clubId, 'refer');
        onInvite();
      }}
    >
      <PromoArt banner="refer-a-friend" icon="refer-a-friend" />
      <span className="promo-card__name">Refer A Friend</span>
      <small>
        {staffInvite
          ? 'Invite Friends To The Club. The Referral Chip Bonus Is For Players Only.'
          : referLine(referral)}
      </small>
    </button>
  );
  const phoneCard = waiting.includes('verify_phone') && (
    <a
      key="verify_phone"
      data-find="verify_phone"
      className="promo-card promo-card--strip"
      data-action="Verify"
      href={
        '/hub/verify-phone?next=' +
        encodeURIComponent(window.location.pathname + window.location.search)
      }
      onClick={() => recordOfferTap(clubId, 'verify_phone')}
    >
      <img
        className="promo-card__banner"
        src={`${import.meta.env.BASE_URL}images/welcome-phone.webp`}
        alt=""
      />
      <img className="promo-card__icon" src={promoIconUrl('claim-reward')} alt="" />
      <span className="promo-card__name">Verify Your Phone</span>
      <small>Get 500 Diamonds</small>
    </a>
  );
  const surveyCards = [
    survey && (
      <button
        key="survey"
        data-find="survey"
        type="button"
        className="promo-card"
        data-action="Start"
        onClick={() => openSurvey(survey)}
      >
        {/* The survey wears its own picture from the feed, as its Micro Tasks
            card does, so it never repeats the Micro Tasks door's painting. */}
        <img
          className="promo-card__banner"
          src={survey.image || promoBannerUrl('fallback')}
          alt=""
          width={1600}
          height={800}
          loading="lazy"
          decoding="async"
          onError={showFallbackArt}
        />
        <img
          className="promo-card__icon"
          src={promoIconUrl('claim-reward')}
          alt=""
          width={512}
          height={512}
          loading="lazy"
          decoding="async"
        />
        <span className="promo-card__name">Smarter.Poker Player Survey</span>
        <small>
          <b className="promo-card__live">
            Earn {survey.payoutDiamonds.toLocaleString('en-US')} Diamonds
          </b>
          Answer Our Poker Player Survey. Paid As Soon As You Finish
        </small>
      </button>
    ),
    receipt && (
      <div key="survey" data-find="survey" className="promo-receipt">
        <img src={promoIconUrl('claim-reward')} alt="" width={56} height={56} />
        <div>
          <strong>Smarter.Poker Player Survey</strong>
          <span>{receipt.payoutDiamonds.toLocaleString('en-US')} Diamonds Credited</span>
          <small>Completed On This Account</small>
        </div>
      </div>
    ),
  ].filter(Boolean);
  const standing = [
    <button
      key="daily_bonus"
      data-find="daily_bonus"
      type="button"
      className="promo-card"
      data-action="Check In"
      onClick={go('daily_bonus', withClubContext('/bonuses', clubId))}
    >
      <PromoArt banner="daily-bonus" icon="daily-bonus" />
      <span className="promo-card__name">Daily Check-In</span>
      <small>
        Check In Every Day For Diamonds That Build Over 7 Days, Plus A Club Arena Reward
      </small>
    </button>,
    <button
      key="challenges"
      data-find="challenges"
      type="button"
      className="promo-card"
      data-action="Open"
      onClick={go('challenges', withClubContext('/challenges', clubId))}
    >
      <PromoArt banner="daily-challenges" icon="claim-reward" />
      <span className="promo-card__name">Daily Challenges</span>
      <small>
        {live('challenges')}
        Complete Daily, Weekly And Monthly Missions For Rewards
      </small>
    </button>,
    ready?.bankrollChallenge && (
      <button
        key="bankroll_challenge"
        data-find="bankroll_challenge"
        type="button"
        className="promo-card"
        data-action="Open"
        onClick={go('bankroll_challenge', withClubContext('/bankroll-challenge', clubId))}
      >
        <PromoArt banner="bankroll-challenge" icon="claim-reward" />
        <span className="promo-card__name">
          {BANKROLL_CHALLENGE.startAmount} To 1K Bankroll Challenge
        </span>
        <small>
          {live('bankroll_challenge')}
          Turn {BANKROLL_CHALLENGE.startAmount} Signup Chips Into{' '}
          {BANKROLL_CHALLENGE.targetAmount.toLocaleString()} Within{' '}
          {BANKROLL_CHALLENGE.timeLimitDays} Days For A{' '}
          {BANKROLL_CHALLENGE.bonusAmount.toLocaleString()} Chip Bonus
        </small>
      </button>
    ),
    <button
      key="jackpot"
      data-find="jackpot"
      type="button"
      className="promo-card"
      data-action="View"
      onClick={() => {
        recordOfferTap(clubId, 'jackpot');
        setShowBBJInfo(true);
      }}
    >
      <PromoArt banner="bad-beat-jackpot" icon="bad-beat-jackpot" />
      <span className="promo-card__name">Bad Beat Jackpot</span>
      <small>
        {live('jackpot')}
        See The Pool, Qualifying Hands And Recent Winners
      </small>
    </button>,
    <button
      key="rakeback"
      data-find="rakeback"
      type="button"
      className="promo-card"
      data-action="View"
      onClick={go('rakeback', withClubContext('/rakeback', clubId))}
    >
      <PromoArt banner="weekly-rakeback" icon="rakeback" />
      <span className="promo-card__name">Weekly Rakeback</span>
      <small>
        {live('rakeback')}
        Track Your Rakeback. Paid Automatically Every Monday
      </small>
    </button>,
    <button
      key="achievements"
      data-find="achievements"
      type="button"
      className="promo-card"
      data-action="Open"
      onClick={go('achievements', withClubContext('/achievements', clubId))}
    >
      <PromoArt banner="achievements" icon="claim-reward" />
      <span className="promo-card__name">Achievements &amp; Badges</span>
      <small>Unlock Badges And Streak Milestones. Select Badges Pay Diamonds</small>
    </button>,
    <button
      key="leaderboards"
      data-find="leaderboards"
      type="button"
      className="promo-card"
      data-action="Open"
      onClick={go('leaderboards', withClubContext('/leaderboard', clubId))}
    >
      <PromoArt banner="leaderboards" icon="bad-beat-jackpot" />
      <span className="promo-card__name">Leaderboards</span>
      <small>
        {live('leaderboards')}
        Compete In Club And Arena Rankings
      </small>
    </button>,
  ].filter(Boolean);
  const trivia = triviaHref && (
    <a
      key="trivia"
      data-find="trivia"
      className="promo-card"
      data-action="Play"
      href={triviaHref}
      onClick={() => recordOfferTap(clubId, 'trivia')}
    >
      <PromoArt banner="club-trivia" icon="free-buy-ticket" />
      <span className="promo-card__name">Club Trivia Freerolls</span>
      <small>Private Club Trivia Nights, Free To Enter</small>
    </a>
  );
  /* THE ONE SEARCH BOX knows every card by the name printed on it. */
  const cardNames: Record<string, string> = {
    verify_phone: 'Verify Your Phone',
    vip: copy?.label ?? '',
    refer: 'Refer A Friend',
    survey: 'Smarter.Poker Player Survey',
    trivia: 'Club Trivia Freerolls',
    spins: 'Diamond Spins',
    daily_bonus: 'Daily Check-In',
    challenges: 'Daily Challenges',
    bankroll_challenge: `${BANKROLL_CHALLENGE.startAmount} To 1K Bankroll Challenge`,
    jackpot: 'Bad Beat Jackpot',
    rakeback: 'Weekly Rakeback',
    achievements: 'Achievements & Badges',
    leaderboards: 'Leaderboards',
    claim: `Claim ${amount} Chips`,
    welcome_spin: 'Free Diamond Spin',
    bonus_spin: 'Free Bonus Spin',
    verify_email: 'Verify Your Email',
  };
  const shownCards = [
    ...[phoneCard, vipCard, inviteCard, ...surveyCards, ...standing, trivia]
      .filter(Boolean)
      .map((el) => String((el as ReactElement).key)),
    ...(diamondSpins ? ['spins'] : []),
    ...waiting.filter((id) => id !== 'verify_phone'),
  ]
    // In the Micro Tasks view the survey is already in the list under the box.
    .filter((id) => cardNames[id] && !(view === 'micro' && id === 'survey'));
  const finds: PromoFind[] = [
    ...[...lead, ...claimable, ...openNow, ...opening].map((c) => ({
      id: c.id,
      name: campaignName(c),
      kind: 'Promo' as const,
    })),
    ...shownCards.map((id) => ({ id, name: cardNames[id], kind: 'Promo' as const })),
    ...announced.map((p) => ({ id: p.id, name: p.title, kind: 'Promo' as const })),
    ...(data?.events ?? []).map((t) => ({
      id: t.id,
      name: titleCase(t.name),
      kind: 'Free Event' as const,
    })),
    ...tasks.map((c) => ({ id: c.id, name: campaignName(c), kind: 'Task' as const })),
    ...feed.offers
      .filter((o) => o !== survey)
      .map((o) => ({ id: o.id, name: taskWords(o.title), kind: 'Task' as const })),
  ];
  const typed = query.trim().toLowerCase();
  /* EACH PILL COUNTS THE CARDS IT SHOWS. Active counted only what could be
     claimed this minute, so a page full of offers read 0 Active, 5 All Offers. */
  const active =
    lead.length +
    claimable.length +
    openNow.length +
    waiting.length +
    // The survey is a micro task, counted once on that pill.
    Number(Boolean(copy && offer)) +
    Number(Boolean(showInvite)) +
    Number(Boolean(diamondSpins)) +
    Number(Boolean(trivia)) +
    standing.length;
  useEffect(() => {
    if (data) onSummary?.({ active, upcoming, micro: tasksUnread ? null : microCount });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, active, upcoming, microCount, tasksUnread]);

  const hasStartHere = Boolean(
    phoneCard ||
    vipCard ||
    inviteCard ||
    diamondSpins ||
    lead.length > 0 ||
    surveyCards.length > 0 ||
    microCount > 0
  );

  return (
    <>
      {hasTools && (
        <div className="arena-switch" role="group" aria-label="Page Side">
          <button type="button" aria-pressed={!showTools} onClick={() => setTools(false)}>
            Player Page
          </button>
          <button type="button" aria-pressed={showTools} onClick={() => setTools(true)}>
            {allowed.engine || allowed.referral ? 'Owner Tools' : 'Agent Tools'}
            {showTools ? (
              <DepositBadge count={unreadCount} />
            ) : (
              <UnreadDepositBadge key={userId + clubId} clubId={clubId} />
            )}
          </button>
        </div>
      )}
      <div hidden={!showTools}>
        <PromoDepositSetup
          ref={hostSwitch}
          clubId={clubId}
          round={round}
          onRead={setHostUnread}
          onAllowed={allow.host}
          onSaved={() => void reload()}
        />
        {showTools && (
          <DepositRequestsPanel
            key={userId + clubId}
            clubId={clubId}
            round={round}
            onRead={setAsksUnread}
            onCount={setUnreadCount}
          />
        )}
        <PromoEngine
          clubId={clubId}
          round={round}
          onRead={setEngineUnread}
          onAllowed={allow.engine}
          onSaved={() => void reload()}
        />
        <PromoResultsPanel clubId={clubId} round={round} onRead={setResultsUnread} />
        <ReferralOwnerControls
          round={round}
          onRead={setOwnerUnread}
          onAllowed={allow.referral}
          onSaved={() => void reload()}
        />
      </div>
      <div hidden={showTools}>
        {data && (
          <PromoSearch
            query={query}
            onQuery={setQuery}
            finds={finds}
            tasksBelow={view === 'micro'}
            onAllTasks={() => onView?.('micro')}
            onPick={(find) => {
              if (find.kind === 'Task') {
                // The task list is long: its own name brings it to the top.
                setQuery(find.name);
                onView?.('micro');
                return;
              }
              setQuery('');
              setSought(find.id);
            }}
          />
        )}
        {/* Introductory offers leave independently when the account or
            campaign reports use. Keep later reloads eligible. */}
        {showNow && hasStartHere && (
          <section className="arena-case arena-ops-case club-offers-list" aria-label="Start Here">
            <div className="promo-grid">
              {phoneCard}
              {vipCard && <section aria-label="VIP Intro">{vipCard}</section>}
              {inviteCard}
              {diamondSpins && <div data-find="spins">{diamondSpins}</div>}
              {lead.length > 0 && (
                <section aria-label="First Deposit Bonus">{lead.map(card)}</section>
              )}
              {surveyCards}
              {/* Active links to the separate task list. Only All Offers includes its card. */}
              {view === 'active' && microCount > 0 && (
                <button type="button" className="promo-task-link" onClick={() => onView?.('micro')}>
                  <img
                    src={promoBannerUrl('micro-tasks')}
                    alt=""
                    width={88}
                    height={52}
                    onError={showFallbackArt}
                  />
                  <span>
                    <strong>Micro Tasks</strong>
                    <small>Check Device Requirements And Rewards</small>
                  </span>
                  <b>Browse ({microCount.toLocaleString('en-US')})</b>
                </button>
              )}
              {view === 'all' && microCount > 0 && (
                <MicroTasksDoor count={microCount} onOpen={() => onView?.('micro')} />
              )}
            </div>
          </section>
        )}
        {(notice || (showNow && (!data || readyHere + claimable.length > 0))) && (
          <section
            className="arena-case arena-ops-case club-offers-list"
            aria-label="Ready For You"
            aria-busy={!data || undefined}
          >
            <h2 className="arena-section-title">
              Ready For You {countHere > 0 && <small>{countHere}</small>}
            </h2>
            {notice && <div role="status">{notice}</div>}
            {!data && <div role="status">Checking Available Rewards</div>}
            {showNow && claimable.map(card)}
            {showNow && referral?.claim && (
              <button
                type="button"
                className="promo-card"
                data-action="Claim"
                disabled={claiming}
                data-find="claim"
                onClick={() => referral.claim && void claim(referral.claim)}
              >
                <PromoArt banner="refer-a-friend" icon="claim-reward" />
                <span className="promo-card__name">Claim {amount} Chips</span>
                <small>Verified Friend Referral</small>
              </button>
            )}
            {showNow && waiting.includes('welcome_spin') && (
              <button
                type="button"
                className="promo-card"
                data-action="Spin"
                data-find="welcome_spin"
                onClick={go('welcome_spin', path + '/wheel')}
              >
                <PromoArt banner="welcome-back" icon="welcome-back" />
                <span className="promo-card__name">Free Diamond Spin</span>
                <small>Use Your One-Time Welcome Spin</small>
              </button>
            )}
            {showNow && waiting.includes('bonus_spin') && (
              <button
                type="button"
                className="promo-card promo-card--strip"
                data-action="Spin"
                data-find="bonus_spin"
                onClick={go('bonus_spin', path + '/wheel?spin=daily-bonus')}
              >
                <PromoArt banner="fallback" icon="welcome-back" />
                <span className="promo-card__name">Free Bonus Spin</span>
                <small>Use Your Daily Bonus Ticket</small>
              </button>
            )}
            {showNow && waiting.includes('verify_email') && (
              <VerifyEmailOffer onTap={() => recordOfferTap(clubId, 'verify_email')} />
            )}
          </section>
        )}

        {view !== 'micro' && (
          <section
            className="arena-case arena-ops-case club-offers-list"
            aria-label="More Ways To Earn"
          >
            <h2 className="arena-section-title">More Ways To Earn</h2>
            <div className="promo-grid">
              {showNow && standing}
              {showNow && openNow.map(card)}
              {showEvents && opening.map(card)}
            </div>
            {showNow && referral && <ReferralProgress referral={referral} />}
            {(data?.partial ||
              ownerUnread ||
              engineUnread ||
              hostUnread ||
              asksUnread ||
              resultsUnread) && (
              <div className="club-offers-retry">
                Some Offers Could Not Be Checked
                <button type="button" onClick={() => void reload()}>
                  Try Again
                </button>
              </div>
            )}
          </section>
        )}
        {showNow && <RecentPayouts clubId={clubId} round={round} />}
        {!showNow && diamondSpins && <div data-find="spins">{diamondSpins}</div>}
        {announcedPanel}
        {((showNow && trivia) || (showEvents && eventCount > 0)) && (
          <section className="arena-case arena-ops-case club-offers-list" aria-label="Freerolls">
            <div className="promo-grid">
              {showNow && trivia}
              {showEvents &&
                data?.events.map((t) => (
                  <button
                    type="button"
                    key={t.id}
                    data-find={t.id}
                    className="promo-card"
                    data-action="Register"
                    onClick={() => {
                      recordOfferTap(clubId, 'freeroll');
                      onTournament(t.id);
                    }}
                  >
                    <PromoArt banner={freeBuyBanner(t.name)} icon="free-buy-ticket" />
                    <span className="promo-card__name">{titleCase(t.name)}</span>
                    <small>{freerollLine(t)}</small>
                  </button>
                ))}
            </div>
          </section>
        )}
        {view === 'micro' && (
          <MicroTasksSection
            userId={userId}
            feed={feed}
            count={microCount}
            onRetry={() => void reload()}
            onOfferTap={() => recordOfferTap(clubId, 'micro_task')}
            onRefresh={reloadTasks}
            openOfferId={selectedSurvey ?? openTask}
            onOpenedOffer={() => {
              setSelectedSurvey(null);
              onOpenedTask?.();
            }}
            search={{ query, onQuery: setQuery }}
          >
            {tasks.filter((c) => !typed || campaignName(c).toLowerCase().includes(typed)).map(card)}
          </MicroTasksSection>
        )}
      </div>

      <ClubBBJModal
        isOpen={showBBJInfo}
        onClose={() => setShowBBJInfo(false)}
        clubId={clubId}
        currentUserId={userId}
      />
    </>
  );
}
