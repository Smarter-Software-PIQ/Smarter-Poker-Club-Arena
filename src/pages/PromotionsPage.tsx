import { usePlayerPreference } from '../hooks/usePlayerPreference';
import AccountMicroTasks from '../components/lobby/AccountMicroTasks';
import ClubPromotions, { type PromoView } from '../components/lobby/ClubPromotions';
import { buildClubTriviaFreerollHref } from '../trivia/triviaLiveBannerModel';
import InstallGuideButtons from '../components/navigation/InstallGuideButtons';
import PokerTutorial from '../components/navigation/PokerTutorial';
import { canWatchTutorial, type InstallPlatform } from '../lib/pokerTutorial';
/**
 *  PROMOTIONS PAGE: Club Promotions And Bonuses With Live Updates
 */

import { useState, useEffect, useRef, useCallback, type RefObject } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { readClubContextParam, withClubContext } from '../utils/clubScopedPath';
import { supabase } from '../lib/supabase';
import { referralIdFor } from '../lib/referralId';
import { masterBus } from '../core/MasterBus';
import { useMasterBusSubscriptions } from '../hooks/useMasterBusSubscription';
import LeaderboardCard from '../components/leaderboard/LeaderboardCard';
import { promoIconUrl, promoMastUrl, type PromoIcon } from '../lib/promoArt';
import ReferralModal from '../components/social/ReferralModal';
import { useAuthUser } from '../hooks/useAuthUser';
import { useToast } from '../components/common/Toast';
import './PromotionsPage.css';
import { useVisibilityRefresh } from '../hooks/useVisibilityRefresh';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { compactChips, formatDateShort as formatDate } from '../utils/format';
import { retryFetch } from '../utils/retryFetch';
import { useIsMounted } from '../hooks/useIsMounted';
import StandardContentLayout from '../components/layouts/StandardContentLayout';
import DiamondsToChipsButton from '../components/games/DiamondsToChipsButton';
import { reportError } from '../utils/errorReporter';
import RewardsOverlayPortal from '../components/rewards/RewardsOverlayPortal';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { ArenaState } from '../components/ops/ArenaOps';
import { formatInt } from '../utils/clubDashboard';
import { publicOrigin } from '../lib/appBase';
import { getMyInviteLink } from '../services/ClubInviteService';
import { useReferralCount } from '../hooks/useReferralCount';
import { usePageTitle } from '../hooks/usePageTitle';

/** The club's name as the route spells it; a raw UUID names nothing. */
function clubContext(clubId?: string): string | undefined {
  if (!clubId || /^[0-9a-f]{8}-/i.test(clubId)) return undefined;
  return clubId.replace(/[-_]/g, ' ');
}

interface Promotion {
  id: string;
  title: string;
  description: string;
  type: 'bonus' | 'freeroll' | 'leaderboard' | 'rakeback' | 'special';
  image_url?: string;
  start_date: string;
  end_date: string;
  prize_pool?: number;
  status?: string;
  requirements?: string;
}

export default function PromotionsPage() {
  usePageTitle('Promotions');
  const { user } = useAuthUser();
  const accountScope = useRef({ userId: user?.id, epoch: 0 });
  if (accountScope.current.userId !== user?.id) {
    accountScope.current = { userId: user?.id, epoch: accountScope.current.epoch + 1 };
  }
  // Claims, referral dialogs and pending reads belong to this player only.
  return <PromotionsAccount key={user?.id ?? 'signed-out'} accountScope={accountScope} />;
}

function PromotionsAccount({
  accountScope,
}: {
  accountScope: RefObject<{ userId: string | undefined; epoch: number }>;
}) {
  useVisibilityRefresh(() => loadPromotions());
  const { clubId: routeClubId } = useParams();
  const location = useLocation();
  /* Inside a club the hamburger stamps `?club=` on this link, so the global
     `/promotions` route opens on THAT club's offers rather than the arena's.
     The path param still wins when both are present. */
  const clubId = routeClubId || readClubContextParam(location.search) || undefined;
  const { user } = useAuthUser();
  const navigate = useNavigate();
  const toast = useToast();

  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const offersFor = useRef<string | null>(null);
  /* ONE PILL MENU FILTERS THE WHOLE PAGE (Dan, 2026-12-22): Active, Upcoming,
     Micro Tasks, All Offers. It opens on All Offers so nothing is hidden until
     the player asks for less. */
  const [savedView, saveView] = usePlayerPreference<PromoView>('PromotionsPage:view', 'all');
  /* A door may ask for the tasks (?view=micro) without changing the player's own
     choice, and for one of them (&task=<offer id>), which opens once and then leaves the
     address, so Back and a reload do not open it again. microTaskPath writes it. */
  const [askedView, setAskedView] = useState<PromoView | null>(null);
  const [openTask, setOpenTask] = useState<string | null>(null);
  useEffect(() => {
    const asked = new URLSearchParams(location.search);
    const task = asked.get('task');
    if (task) setOpenTask(task);
    setAskedView(task || asked.get('view') === 'micro' ? 'micro' : null);
  }, [location.key, location.search]);
  const onOpenedTask = useCallback(() => {
    setOpenTask(null);
    const asked = new URLSearchParams(location.search);
    if (!asked.has('task')) return;
    asked.delete('task');
    navigate({ pathname: location.pathname, search: asked.toString() }, { replace: true });
  }, [location.pathname, location.search, navigate]);
  const view = askedView ?? savedView;
  const setView = useCallback(
    (next: PromoView) => {
      setAskedView(null);
      saveView(next);
    },
    [saveView]
  );
  const filter: 'all' | 'active' | 'upcoming' = view === 'micro' ? 'all' : view;
  const [showReferral, setShowReferral] = useState(false);
  /* Each pill counts the cards its view shows, plus the club's announced events. */
  const [memberOffers, setMemberOffers] = useState<{
    active: number;
    upcoming: number;
    /** Null when the tasks could not be read, which is not zero. */
    micro: number | null;
  } | null>(null);
  const offersCount = memberOffers ?? { active: 0, upcoming: 0, micro: 0 };
  const onAccountTasks = useCallback(
    (micro: number) => setMemberOffers({ active: 0, upcoming: 0, micro }),
    []
  );
  const [guide, setGuide] = useState<InstallPlatform>();
  useEffect(() => setGuide(undefined), [location.key]);
  const [visiblePromoCards, setVisiblePromoCards] = useState(new Set<number>());
  /* A press anywhere on an offer opens it (Dan, 2026-12-22). */
  const [openPromo, setOpenPromo] = useState<string | null>(null);
  const loadPromotionsRef = useRef(async () => {});
  const isMounted = useIsMounted();
  const accountEpoch = accountScope.current.epoch;
  const ownsAccount = () =>
    isMounted.current &&
    accountScope.current.epoch === accountEpoch &&
    accountScope.current.userId === user?.id;

  // The player's own referral code. This modal used to invent one
  // (`user.id.slice(0, 8).toUpperCase()`) and hand it out beside a link to
  // `https://clubarena.poker/join`, which is neither the production domain nor
  // a route that exists. Nobody who followed it could arrive anywhere, and the
  // code it displayed matched no player, so redemption refused it as an unknown
  // inviter. Both halves now come from the same place the rest of the app
  // shares from: the real player_number, on the real invite route.
  const [playerNumber, setPlayerNumber] = useState<string | null>(null);
  // The deposit text names the player by Poker Alias (Dan, 2026-12-25).
  const [pokerAlias, setPokerAlias] = useState<string | null>(null);
  const [profileOwner, setProfileOwner] = useState<string | null>(null);
  const totalReferrals = useReferralCount(user?.id ?? null);
  useEffect(() => {
    let cancelled = false;
    setPlayerNumber(null);
    setPokerAlias(null);
    setProfileOwner(user?.id ?? null);
    if (!user?.id) return;
    (async () => {
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('player_number, alias, username')
          .eq('id', user.id)
          .maybeSingle();
        if (!ownsAccount() || cancelled) return;
        /* THE ERROR IS READ, because the fallback below is the exact bug the
           comment on this block describes. `error` was never destructured, so
           a failed read left `playerNumber` null and `referralCode` fell back
           to `user.id` - which is what used to be shared, matched no player,
           and made redemption refuse the inviter. A failed read now leaves the
           link unbuilt rather than building a wrong one. */
        if (error) {
          reportError(error, 'PromotionsPage.referral_code_lookup');
          return;
        }
        setPlayerNumber(referralIdFor(data?.player_number));
        setPokerAlias(
          (typeof data?.alias === 'string' && data.alias.trim()) ||
            (typeof data?.username === 'string' && data.username.trim()) ||
            null
        );
      } catch (e) {
        reportError(e, 'PromotionsPage.referral_code_lookup');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id, isMounted]);

  /* NO user.id FALLBACK. A player number is the only thing redemption
     recognises; sharing an account id produced a link that always refused. If
     the number is not known the link is simply not offered. */
  const referralCode = profileOwner === user?.id ? playerNumber || '' : '';

  /* SHARE & INVITE (Dan 2026-10-15): the shared link is the player's own short
     link (smarter.poker/i/<CODE>), which carries a signed-out friend through
     signup and credits the sender. Until it loads, or if fn_club_invite_link
     fails, the ref link is shared exactly as before. Keyed to club and
     account so a link for one never shows on the other. */
  const inviteScope = `${clubId || ''}:${user?.id || ''}`;
  const [offerClub, setOfferClub] = useState<{ scope: string; id: string } | null>(null);
  const [clubUnread, setClubUnread] = useState(false);
  const [clubTry, setClubTry] = useState(0);
  const [shortInvite, setShortInvite] = useState<{ scope: string; url: string } | null>(null);
  const [resolvedClub, setResolvedClub] = useState<{
    scope: string;
    uuid: string;
  } | null>(null);
  useEffect(() => {
    if (!clubId || !user?.id) return;
    let alive = true;
    const scope = `${clubId}:${user.id}`;
    resolveClubUUID(clubId)
      .then((uuid) => {
        if (alive) setResolvedClub({ scope, uuid });
      })
      .catch((err) => reportError(err, 'PromotionsPage.resolveClubUUID'));
    resolveClubUUID(clubId)
      .then((uuid) => getMyInviteLink(uuid))
      .then((link) => {
        if (alive) setShortInvite({ scope, url: link.shortUrl });
      })
      .catch((err) => reportError(err, 'PromotionsPage.shortInviteLink'));
    return () => {
      alive = false;
    };
  }, [clubId, user?.id, clubTry]);

  const resolvedClubUuid =
    resolvedClub && resolvedClub.scope === inviteScope
      ? resolvedClub.uuid
      : clubId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clubId)
        ? clubId
        : null;

  // The short link needs no player number; only the old ref link does.
  const referralLink =
    clubId && shortInvite && shortInvite.scope === inviteScope
      ? shortInvite.url
      : clubId && referralCode
        ? `${publicOrigin()}/hub/club-arena/invite/${clubId}?ref=${referralCode}`
        : '';

  // Safety timeout: prevent infinite skeleton if auth/Supabase hangs
  useEffect(() => {
    const timeout = setTimeout(() => setLoading(false), 5000);
    return () => clearTimeout(timeout);
  }, []);

  useEffect(() => {
    loadPromotionsRef.current = loadPromotions;
  });

  const loadPromotionsCb = useCallback(() => {
    loadPromotionsRef.current();
  }, []);

  useEffect(() => {
    let isMounted = true;
    loadPromotions(() => isMounted);

    // Real-time promotions updates (INSERT + UPDATE + DELETE)
    const channelKey = clubId ? `promotions-live-${clubId}` : 'promotions-live';

    /* DB LOAD PASS 2026-08-24: this subscription had no filter, so every
       promotion write for every club on the platform was delivered here and
       re-ran the page's own club-scoped query, and could even toast "New
       promotion available!" for another club's promotion.

       The route param may be a slug, so the club UUID has to be resolved
       before the filter can be built; hence the async setup. Without a clubId
       this is the global promotions surface and there is no narrower scope to
       apply. Do not remove the filter on the club route. */
    let acquiredChannel: ReturnType<typeof masterBus.getOrCreateChannel> | null = null;
    const setupRealtime = async () => {
      const resolvedClubId = clubId
        ? await resolveClubUUID(clubId).catch((err) => {
            reportError(err, 'PromotionsPage.offerClub');
            return null;
          })
        : null;
      // Said on the page with Try Again, or the club's offers silently vanish.
      if (isMounted) setClubUnread(Boolean(clubId && !resolvedClubId));

      /* A club slug that fails to resolve must NOT fall through to an
         unfiltered subscription. Spreading `...(resolved ? {filter} : {})`
         reads as harmless, but on the failure path it silently restores the
         platform-wide firehose this scoping exists to remove - and
         tests/no-unfiltered-realtime-firehose.test.ts is static, so it cannot
         see a runtime widening. No scope means no subscription; the page still
         renders from its initial load. (clubId absent entirely is different:
         that is the legitimate global promotions surface.) */
      if (clubId && !resolvedClubId) return;
      if (resolvedClubId && isMounted) setOfferClub({ scope: inviteScope, id: resolvedClubId });
      if (!isMounted) return;

      const channel = masterBus.getOrCreateChannel(channelKey);
      acquiredChannel = channel;
      channel
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'promotions',
            ...(resolvedClubId ? { filter: `club_id=eq.${resolvedClubId}` } : {}),
          },
          (payload) => {
            if (!isMounted) return;
            if (payload.eventType === 'INSERT') {
              toast.info('New Promotion Available');
            }
            loadPromotionsRef.current();
          }
        )
        .subscribe((status: string, err?: Error) => {
          if (status === 'CHANNEL_ERROR') {
            if (err) reportError(err?.message || err, 'PromotionsPage._Realtime_channel_error');
          }
          if (status === 'TIMED_OUT') {
            console.warn('[PromotionsPage] Realtime channel timed out');
          }
        });
    };
    masterBus.registerChannelFactory?.(channelKey, () => {
      if (isMounted) void setupRealtime();
    });
    void setupRealtime();

    return () => {
      isMounted = false;
      masterBus.removeChannelFactory?.(channelKey);
      if (acquiredChannel) {
        masterBus.removeRegisteredChannel(channelKey, acquiredChannel);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId, clubTry]);

  // ── Bus Listeners: cross-page reactivity ──
  useMasterBusSubscriptions(
    ['ANNOUNCEMENT_CHANGED', 'CLUB_UPDATED', 'CLUB_SETTINGS_UPDATED'],
    loadPromotionsCb,
    { debounce: 1000 }
  );

  const loadPromotions = async (getIsMounted?: () => boolean) => {
    // A refresh keeps the offers on screen until a newer answer replaces them.
    const held = offersFor.current === (clubId ?? '');
    if (!held) {
      setLoading(true);
      setLoadError(null);
    }
    try {
      let query = supabase
        .from('promotions')
        .select(
          // promotions real columns are name/banner_url/status (not title/image_url/
          // is_active), aliased so the UI fields keep working. See PromotionService.
          'id, title:name, description, type, image_url:banner_url, start_date, end_date, prize_pool, status, requirements, club_id'
        )
        .order('start_date', { ascending: false });

      if (clubId) {
        const resolvedId = await resolveClubUUID(clubId);
        query = query.eq('club_id', resolvedId);
      }

      const { data, error } = await retryFetch(() => query.limit(20).then((r) => r), {
        maxRetries: 2,
        isMountedRef: isMounted,
      });

      if (!ownsAccount() || (getIsMounted && !getIsMounted())) return;

      if (error) throw error;
      setPromotions(data || []);
      setLoadError(null);
      offersFor.current = clubId ?? '';
    } catch (error) {
      if (!ownsAccount() || (getIsMounted && !getIsMounted())) return;
      reportError(error, 'PromotionsPage.Failed_to_load_promotions');
      if (!held)
        setLoadError('Promotions Could Not Be Loaded. Existing Offers Have Not Been Changed.');
      toast.error('Failed to load promotions');
    }
    if (!ownsAccount() || (getIsMounted && !getIsMounted())) return;
    setLoading(false);
  };

  const now = new Date();
  const filteredPromos = promotions.filter((p) => {
    const start = new Date(p.start_date);
    const end = new Date(p.end_date);

    if (filter === 'active') {
      return start <= now && end >= now;
    } else if (filter === 'upcoming') {
      return start > now;
    }
    return true;
  });

  // Stagger promo cards
  useEffect(() => {
    setVisiblePromoCards(new Set());
    const timers = filteredPromos.map((_, i) =>
      setTimeout(() => setVisiblePromoCards((prev) => new Set([...prev, i])), i * 50)
    );
    return () => timers.forEach((t) => clearTimeout(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredPromos.length]);

  // The page's own chrome icons. The throwable kit's trophy and star are gold.
  const getTypeIcon = (type: string): PromoIcon => {
    switch (type.toLowerCase()) {
      case 'leaderboard':
      case 'high_hand':
        return 'bad-beat-jackpot';
      case 'rakeback':
      case 'rake_race':
        return 'rakeback';
      case 'bonus':
      case 'milestone':
        return 'claim-reward';
      default:
        return 'free-buy-ticket';
    }
  };

  const formatPromoType = (type: string): string => {
    const labels: Record<string, string> = {
      bonus: 'Bonus',
      freeroll: 'Freeroll',
      leaderboard: 'Leaderboard',
      rakeback: 'Rakeback',
      special: 'Special',
      high_hand: 'High Hand',
      rake_race: 'Rake Race',
      milestone: 'Milestone',
    };
    return (
      labels[type.toLowerCase()] || type.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
    );
  };

  const getTimeRemaining = (endDate: string): string => {
    const end = new Date(endDate);
    const diffMs = end.getTime() - now.getTime();
    const diffDays = Math.floor(diffMs / 86400000);
    const diffHours = Math.floor((diffMs % 86400000) / 3600000);

    if (diffDays > 0) return `${diffDays}d ${diffHours}h`;
    if (diffHours > 0) return `${diffHours}h`;
    return 'Ending Soon';
  };

  const countFor = (view: 'all' | 'active' | 'upcoming') =>
    promotions.filter((p) => {
      const start = new Date(p.start_date);
      const end = new Date(p.end_date);
      if (view === 'active') return start <= now && end >= now;
      if (view === 'upcoming') return start > now;
      return true;
    }).length;

  return (
    <StandardContentLayout className="promotions-page arena-workspace">
      {/* #SmarterDesign (Dan 2026-11-27): the chrome mast with the club's name
          and the "?" help, the two doors as chrome keys, and every offer as a
          chrome row in one case. The painted Rewards Circuit console is the
          old style.
          THE MAST WEARS THE PROMOTIONS PAINTING (Dan, 2026-12-25: the header
          image "DOESN'T MATCH" what the page does). It borrowed the Club
          Control room and its dial; it is the crown, chips and gift now. The
          live status line under it is gone and the pills sit directly
          beneath (same order). */}
      <ArenaWorkspaceHeader
        area="finance"
        panoramaSrc={promoMastUrl()}
        emblem={
          <img className="promotions-page__emblem" src={promoIconUrl('claim-reward')} alt="" />
        }
        title="Promotions"
        context={clubContext(clubId)}
        summary="Active Club Offers, Scheduled Events, Referral Rewards And Leaderboard Races, With The Live Eligibility And Claim Workflows Beneath Them."
      />
      <div className="promo-view-pills" role="group" aria-label="Offer View">
        {(
          [
            ['active', 'Active', countFor('active') + offersCount.active],
            ['upcoming', 'Upcoming', countFor('upcoming') + offersCount.upcoming],
            ['micro', 'Micro Tasks', offersCount.micro],
            [
              'all',
              'All Offers',
              offersCount.micro === null
                ? null
                : promotions.length + offersCount.active + offersCount.upcoming + offersCount.micro,
            ],
          ] as const
        ).map(([key, label, total]) => (
          <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}>
            <b>
              {loading || (user?.id && !memberOffers) || total === null ? '-' : formatInt(total)}
            </b>
            <span>{label}</span>
          </button>
        ))}
      </div>
      <div className="arena-switch arena-ops-keys arena-ops-primary">
        <button type="button" onClick={() => navigate(withClubContext('/bonuses', clubId))}>
          Daily Check-In
        </button>
        <button type="button" aria-haspopup="dialog" onClick={() => setShowReferral(true)}>
          Invite Friends
        </button>
      </div>

      {!user?.id && view === 'micro' && (
        <section className="arena-case arena-ops-case club-offers-list" aria-label="Micro Tasks">
          <h2 className="arena-section-title">Micro Tasks</h2>
          <ArenaState tone="empty" title="Sign In To See Micro Tasks" />
        </section>
      )}
      {user?.id && !clubId && (
        <AccountMicroTasks
          userId={user.id}
          view={view}
          onView={setView}
          onCount={onAccountTasks}
          openTask={openTask}
          onOpenedTask={onOpenedTask}
        />
      )}
      {user?.id && !clubId && view !== 'micro' && (
        <section className="arena-case arena-ops-case club-offers-list" aria-label="Choose A Club">
          <h2 className="arena-section-title">Club Offers</h2>
          <ArenaState
            tone="empty"
            title="Open A Club To See Its Offers"
            message="Deposit Bonuses And Free Events Belong To A Club."
            actions={
              <button type="button" onClick={() => navigate('/')}>
                My Clubs
              </button>
            }
          />
        </section>
      )}
      {user?.id && clubId && clubUnread && offerClub?.scope !== inviteScope && (
        <section
          className="arena-case arena-ops-case club-offers-list"
          aria-label="Club Offers Unavailable"
        >
          <h2 className="arena-section-title">Club Offers</h2>
          <ArenaState
            tone="error"
            title="Club Offers Could Not Be Loaded"
            actions={
              <button type="button" onClick={() => setClubTry((n) => n + 1)}>
                Try Again
              </button>
            }
          />
        </section>
      )}
      {user?.id && offerClub?.scope === inviteScope && (
        <ClubPromotions
          key={inviteScope}
          clubId={offerClub.id}
          userId={user.id}
          onInvite={() => setShowReferral(true)}
          tracked={Boolean(shortInvite?.scope === inviteScope && shortInvite.url)}
          triviaHref={buildClubTriviaFreerollHref(offerClub.id)}
          onTournament={(id) => navigate(withClubContext('/tournaments/' + id, offerClub.id))}
          onSummary={setMemberOffers}
          view={view}
          onView={setView}
          openTask={openTask}
          onOpenedTask={onOpenedTask}
          announced={promotions}
          pokerAlias={profileOwner === user.id ? pokerAlias : null}
        />
      )}
      {user?.id && canWatchTutorial(location.pathname) && (
        <>
          <InstallGuideButtons busy={!!guide} onSelect={setGuide} />
          {guide && (
            <PokerTutorial
              club={false}
              install={guide}
              onReplayEnd={(unavailable) => {
                setGuide(undefined);
                if (unavailable) toast.error('Tutorial Unavailable. Please Try Again.');
              }}
            />
          )}
        </>
      )}

      {/* Announced events only. An offer a player claims is a promo engine
          campaign above, which pays: the Claim that stood here recorded a row
          and moved no chips. An empty list says nothing under a full page. */}
      {view !== 'micro' && (loading || loadError || promotions.length > 0) && (
        <section className="arena-case arena-ops-case" aria-label="Club Offers">
          <h2 className="arena-section-title">
            Club Offers
            <small>
              {filteredPromos.length} {filter.charAt(0).toUpperCase() + filter.slice(1)}
            </small>
          </h2>

          {loading ? (
            <ArenaState tone="loading" title="Reading The Offer Index" />
          ) : loadError ? (
            <ArenaState
              tone="error"
              title="Offers Unavailable"
              message={loadError}
              actions={
                <button type="button" onClick={() => void loadPromotions()}>
                  Try Again
                </button>
              }
            />
          ) : filteredPromos.length === 0 ? (
            <ArenaState
              tone="empty"
              title={
                filter === 'active'
                  ? 'No Active Promotions'
                  : filter === 'upcoming'
                    ? 'No Upcoming Promotions'
                    : 'No Promotions'
              }
              message={
                filter === 'active'
                  ? 'There Are No Promotions Running Right Now. Check Back Soon.'
                  : filter === 'upcoming'
                    ? 'No Promotions Are Scheduled Yet. Stay Tuned.'
                    : 'No Promotions Have Been Created For This Club Yet.'
              }
            />
          ) : (
            <ul className="promo-list arena-ops-rows arena-ops-rows--single" aria-label="Offers">
              {filteredPromos.map((promo, index) => {
                const running = new Date(promo.end_date) > now && new Date(promo.start_date) <= now;
                const endingSoon =
                  running && new Date(promo.end_date).getTime() - now.getTime() < 86400000;
                return (
                  /* One chrome row: the render beside the words, the figures on
                   one line, Claim a chrome key at the end. The stagger still
                   lifts each row in, from the sheet rather than inline. */
                  <li
                    key={promo.id}
                    className={`promo-row arena-ledger-row${visiblePromoCards.has(index) ? ' promo-row--shown' : ''}`}
                    data-type={promo.type}
                    data-find={promo.id}
                  >
                    <button
                      type="button"
                      className="promo-row__open"
                      aria-expanded={openPromo === promo.id}
                      aria-label={`${promo.title} Details`}
                      onClick={() => setOpenPromo(openPromo === promo.id ? null : promo.id)}
                    />
                    <span className="promo-row__render" aria-hidden="true">
                      <img
                        src={promoIconUrl(getTypeIcon(promo.type))}
                        alt=""
                        width={96}
                        height={96}
                        loading="lazy"
                      />
                    </span>
                    <span className="promo-row__lines">
                      <span className="promo-row__type">{formatPromoType(promo.type)}</span>
                      <span className="promo-row__title">{promo.title}</span>
                      {promo.description && (
                        <span className="promo-row__desc">{promo.description}</span>
                      )}
                      <span className="promo-row__meta">
                        <span className="promo-row__fact">
                          <span className="promo-row__label">Runs</span>
                          <span className="promo-row__figure">
                            {formatDate(promo.start_date)} To {formatDate(promo.end_date)}
                          </span>
                        </span>
                        {promo.prize_pool != null && promo.prize_pool > 0 && (
                          <span className="promo-row__fact">
                            <span className="promo-row__label">Prize</span>
                            <span className="promo-row__figure" data-tone="blue">
                              {compactChips(promo.prize_pool)}
                            </span>
                          </span>
                        )}
                        {running && (
                          <span className="promo-row__fact">
                            <span className="promo-row__label">Left</span>
                            <span
                              className="promo-row__figure"
                              data-tone={endingSoon ? 'red' : 'blue'}
                            >
                              {getTimeRemaining(promo.end_date)}
                            </span>
                          </span>
                        )}
                      </span>
                      {openPromo === promo.id && (
                        <span className="promo-row__details">
                          <span>
                            {running
                              ? 'Running Now'
                              : new Date(promo.start_date) > now
                                ? `Starts ${formatDate(promo.start_date)}`
                                : `Ended ${formatDate(promo.end_date)}`}
                          </span>
                          <span>{promo.requirements || 'Open To Every Member Of This Club.'}</span>
                        </span>
                      )}
                      {/* Leaderboard promotions carry their standings in the same row. */}
                      {promo.type === 'leaderboard' && (
                        <span className="promo-row__board">
                          <LeaderboardCard
                            promotionId={promo.id}
                            title={`${promo.title || 'Leaderboard'} Rankings`}
                            limit={5}
                            showCurrentUser={true}
                            variant="glass"
                          />
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* THE DIAMOND GAMES (Dan 2026-09-07; restored 2026-09-11). The wheel,
          the board and the curve are a promotion the club runs, so the door
          belongs on this page. It went missing when the Rewards Circuit rewrite
          landed on main and this branch's own copy of the page was replaced by
          it; the merge put it back on the component every other surface uses,
          rather than as a second banner that could drift from the rest. One
          rule decides when it shows, and it lives in DiamondsToChipsButton. */}
      <DiamondsToChipsButton
        clubId={clubId ?? null}
        alwaysShow
        size="large"
        className="promotions-diamond-games"
        onGo={(to) => navigate(to)}
      />

      {/* Referral Modal */}
      <RewardsOverlayPortal>
        <ReferralModal
          isOpen={showReferral}
          onClose={() => setShowReferral(false)}
          referralCode={referralCode}
          referralLink={referralLink}
          totalReferrals={totalReferrals}
          clubId={resolvedClubUuid}
        />
      </RewardsOverlayPortal>
    </StandardContentLayout>
  );
}
