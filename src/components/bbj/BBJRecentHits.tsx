/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  BBJ RECENT HITS — "Last 5 Bad Beat Jackpot Winners"
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The Winner tab of the jackpot popup: one row per hit - the total paid, the
 * game and the stakes it was hit at, the jackpot winner's avatar, name, player
 * number and share, then hole cards against hole cards with each player's name
 * underneath, and the board. Tapping a row opens the full hand rundown
 * (BBJHandDetail).
 *
 * THE ROW DRAWS STORED CARDS ONLY (Dan 2026-11-13). It used to derive each
 * player's five-card hand with bestFive() and print it as "Bad Beat Hand" and
 * "Lost To"; both are removed. hand_history stores the hole cards, the board
 * and the blinds, and that is exactly what a player now reads here.
 *
 * THE AVATAR IS THE CLUB AVATAR (Dan, 2026-08-27: "you need to use there club
 * avatar as the image, not there profile pics"). fn_bbj_recent_hits serves
 * profiles.arena_avatar_url - Club Arena's own column, library art, the same
 * one the felt reads - and never profiles.avatar_url, which is the social
 * media photo and is not this app's to display. That arrives as a Hub-relative
 * path like /avatars/table/vip_spartan@2x.webp, so it goes through
 * getAvatarWithFallback exactly as SeatSlot does: absolute Hub origin (so it
 * also resolves in local dev), and a deterministic monogram when a winner has
 * not picked one.
 *
 * Every figure comes from fn_bbj_recent_hits, which reads the payout ledger and
 * derives each player's ROLE from which uid actually received which share. It
 * deliberately does not trust the stored column names: in bbj_payouts /
 * bbj_winners, "winner" means winner OF THE JACKPOT (the bad-beat holder, who
 * LOST the hand) and "loser" means the player who won the pot. Reading those
 * columns naively puts the wrong name against the wrong hand.
 */

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import CardImage from '../table/CardImage';
import { toDeckCards } from '../../utils/deckCards';
import type { Card as DeckCard } from '../table/CardImage';
import { getAvatarWithFallback } from '../../utils/avatarGenerator';
import { titleCase } from '../../utils/handReplay';
import { isAnonymousSeatName } from '../../lib/anonymousHand';
import { reportError } from '../../utils/errorReporter';
import './BBJRecentHits.css';
import { jackpotChips, jackpotSplit, jackpotTotalAtPercent } from '../../utils/jackpotExact';
import { gameTypeLabel, stamp } from '../../utils/handFormat';
import { stakesLabel } from '../../lib/bettingStructure';

export interface BBJRecentHitsProps {
  poolId: string | null;
  limit?: number;
  /** Compact popup: latest five only, without history heading or paging. */
  recentOnly?: boolean;
  /** Highlights the viewer's own row. Name is the fallback when no id is known. */
  currentUserName?: string | null;
  /** The viewer's user id - unique, unlike a display name. */
  currentUserId?: string | null;
  /** Opens the hand rundown for a hit. Rows are inert when omitted. */
  onOpenHand?: (payoutId: string) => void;
  /** Live pool, only used to size the example figures when nothing has hit. */
  poolAmount?: number;
  /**
   * WHICH JACKPOT (Dan 2026-09-11: "SEPERATE BBJ WINERS, AND MINI BBJ WINNERS").
   * `main` and `mini` ask fn_bbj_recent_hits for one list each; `all` is the
   * mixed list the ticker and the hit feed still read. Defaults to `all` so an
   * older caller sees exactly what it saw.
   */
  kind?: 'main' | 'mini' | 'all';
}

/** Card as stored in hand_history: full suit names, rank 2-9/T/J/Q/K/A. */
interface HistoryCard {
  rank: string;
  suit: string;
}

interface Recipient {
  name: string;
  amount: number;
  role: 'bad_beat' | 'hand_winner' | 'table';
}

interface Hit {
  payout_id: string;
  awarded_at: string;
  hand_number: number;
  total_payout: number | string | null;
  bad_beat_user_id: string | null;
  bad_beat_player_number: string | null;
  bad_beat_avatar_url: string | null;
  bad_beat_name: string;
  bad_beat_hand: string | null;
  bad_beat_amount: number | string | null;
  bad_beat_cards: HistoryCard[] | null;
  hand_winner_name: string;
  hand_winner_hand: string | null;
  hand_winner_amount: number | null;
  hand_winner_cards: HistoryCard[] | null;
  board: HistoryCard[] | null;
  game_variant: string | null;
  /** The hand's own blinds, as hand_history stored them. */
  small_blind?: number | string | null;
  big_blind?: number | string | null;
  table_player_count: number | null;
  recipients: Recipient[];
  /** How many jackpots this pool has paid in total, not just on this page. */
  total_hits?: number | null;
  /**
   * Which jackpot paid it (BBJ phase 6, 2026-09-07). A mini is a flat amount
   * out of the backup reserve for a hand that came close to the main bar, and
   * it belongs in this list beside the main ones - but unlabelled it would read
   * as a main jackpot that paid a few hundred chips, which is the page telling
   * a player something untrue. Optional: absent means main, which is every hit
   * that predates the mini.
   */
  kind?: 'main' | 'mini' | null;
}

/**
 * WHAT A WIN LOOKS LIKE, when this pool has never paid one.
 *
 * Dan asked for the Winner page to be seeded so it does not read as broken on a
 * club whose jackpot has not hit yet. These rows are RENDERED, not written to
 * the ledger, and every one is stamped EXAMPLE and greyed.
 *
 * That distinction is the whole point. Three invented rows in bbj_payouts would
 * have made the page look identical - and no player could then tell a jackpot
 * this club really paid from one that never happened, because there would be
 * nothing to tell them apart by. The page stops looking empty either way; only
 * one of the two keeps a money surface honest.
 *
 * The hands are the published minimum qualifying hands from the Qualifying
 * Hands tab, so all three tabs teach the same rule.
 */
const EXAMPLE_HITS: Array<{
  id: string;
  hand: string;
  cards: DeckCard[];
  share: number;
  name: string;
  playerId: string;
  dateStr: string;
}> = [
  {
    id: 'ex-nlh',
    name: 'TexasShark',
    playerId: '394821',
    dateStr: '2026-06-12 14:22:05',
    hand: 'Aces Full Of Jacks',
    cards: [
      { rank: 'A', suit: 's' },
      { rank: 'A', suit: 'h' },
      { rank: 'A', suit: 'c' },
      { rank: 'J', suit: 's' },
      { rank: 'J', suit: 'h' },
    ],
    share: 0.5,
  },
  {
    id: 'ex-plo',
    name: 'OmahaKing88',
    playerId: '821034',
    dateStr: '2026-07-04 22:15:10',
    hand: 'Four Of A Kind, Kings',
    cards: [
      { rank: 'K', suit: 's' },
      { rank: 'K', suit: 'h' },
      { rank: 'K', suit: 'c' },
      { rank: 'K', suit: 'd' },
      { rank: '2', suit: 's' },
    ],
    share: 0.5,
  },
  {
    id: 'ex-sf',
    name: 'RiverRat',
    playerId: '105822',
    dateStr: '2026-08-01 09:05:44',
    hand: 'Straight Flush, Eight High',
    cards: [
      { rank: '8', suit: 's' },
      { rank: '7', suit: 's' },
      { rank: '6', suit: 's' },
      { rank: '5', suit: 's' },
      { rank: '4', suit: 's' },
    ],
    share: 0.5,
  },
];

/**
 * Dan 2026-08-27: "double the size of the current avatar, and remove the circle
 * frame. avatars should display here like they do on the table with no
 * background. remove the 1 pill tag at the bottom."
 *
 * So this row no longer uses PlayerAvatar, which draws a circular crop, a VIP
 * ring, a presence dot and the level badge that pill came from. The library art
 * is a free-standing bust with its own transparency — the felt renders it as a
 * bare <img> and so does this, at 96px against the old 48. DOUBLE, which is what
 * was asked for: it was drawn at 60 for a week, and 60 is not double 48.
 *
 * The number must match the CSS box (.bbj-hits__avatar). It has now been wrong
 * twice - 96 against a 76px box, then 76 against a 60px box - each time
 * over-fetching the image AND writing intrinsic width/height attributes that
 * disagree with what is rendered. tests/unit/bbjAvatarSize.test.ts reads both
 * files and fails if they part company again.
 */
const BBJ_AVATAR_PX = 96;

/**
 * jsonb arrives parsed, but this renders money - never let a shape surprise
 * throw inside the map and blank the whole panel.
 */
function normalize(data: unknown): Hit[] {
  return ((data || []) as Hit[]).map((h) => ({
    ...h,
    recipients: Array.isArray(h.recipients) ? h.recipients : [],
    board: Array.isArray(h.board) ? h.board : [],
    bad_beat_cards: Array.isArray(h.bad_beat_cards) ? h.bad_beat_cards : null,
    hand_winner_cards: Array.isArray(h.hand_winner_cards) ? h.hand_winner_cards : null,
  }));
}

export function BBJRecentHits({
  poolId,
  limit = 5,
  recentOnly = false,
  currentUserName,
  currentUserId,
  onOpenHand,
  poolAmount = 0,
  kind = 'all',
}: BBJRecentHitsProps) {
  const kindArg = kind === 'all' ? null : kind;
  const readLimit = recentOnly ? 5 : limit;
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const layoutKey = `${poolId}:${kindArg}:${readLimit}`;
  /**
   * PAGING. The list ended at `limit` and said nothing about the rest.
   *
   * `fn_bbj_recent_hits` capped at 25 with no cursor, so the 26th jackpot a
   * club ever paid was unreachable from the product entirely; on top of that
   * the popup asked for 5 and the page for 10, so a pool with 24 hits showed
   * ten and gave no hint the other fourteen existed. The RPC now takes a
   * keyset cursor and returns `total_hits`, which is what lets this offer
   * another page only when there genuinely is one.
   */
  const [loadingMore, setLoadingMore] = useState(false);
  const [total, setTotal] = useState<number | null>(null);
  const [moreFailed, setMoreFailed] = useState(false);
  /**
   * Bumped by a live `bbj_winners` INSERT.
   *
   * AUDIT 2026-08-27: every other BBJ surface was already live — the table's
   * pool ticker, BadBeatJackpotPage's toast — and this one, the list a player
   * actually opens after a jackpot lands, was the only mount-only
   * fetch on the feature. Its effect keyed on [poolId, limit], and neither
   * changes when a hit arrives, so the rows sat stale until the component
   * unmounted. The pool number above it would tick up while the list under it
   * still showed the previous five winners.
   */
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!poolId) return;
    let hasSubscribedOnce = false;
    const instanceSuffix = Math.random().toString(36).slice(2, 9);
    const channel = supabase
      .channel(`bbj-recent-hits-${poolId}-${instanceSuffix}`)
      /* FILTERED. The channel NAME was scoped to the pool and the subscription
         was not, so every jackpot anywhere on the platform - any club, any
         union - forced a full refetch of this pool's list. The sibling surface
         (BadBeatJackpotPage) already filters on pool_id. */
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'bbj_winners',
          filter: `pool_id=eq.${poolId}`,
        },
        () => setRevision((r) => r + 1)
      )
      .subscribe((status: string) => {
        if (status === 'SUBSCRIBED') {
          if (hasSubscribedOnce) setRevision((r) => r + 1);
          hasSubscribedOnce = true;
        }
      });
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [poolId]);

  // Scope changes need a new initial read, even when returning to a prior pool.
  useEffect(() => {
    setHits(null);
    setSettledKey(null);
  }, [poolId, readLimit, kindArg]);

  useEffect(() => {
    if (!poolId) return;
    let alive = true;
    /* A NEW POOL IS NOT THE OLD POOL'S ROWS.
       `hits` was only ever assigned on success, so switching clubs left the
       previous club's winners and payout figures mounted - and because
       `hits !== null` the skeleton never showed, so there was no visible moment
       of loading to suggest they were stale. `failed` had the mirror problem:
       nothing ever set it back to false, so one transient RPC error stuck the
       panel on its error message for the life of the component, including
       through the realtime refetch after a real jackpot landed. */
    // A live refresh keeps the rows on screen. Only a new scope needs its
    // first-layout skeleton; replacing it on every hit moves the whole page.
    setTotal(null);
    setFailed(false);
    setMoreFailed(false);
    (async () => {
      try {
        const { data, error } = await supabase.rpc('fn_bbj_recent_hits', {
          p_pool_id: poolId,
          p_limit: readLimit,
          p_kind: kindArg,
        });
        if (!alive) return;
        if (error) {
          setFailed(true);
          reportError(error, 'BBJRecentHits.load_failed');
          return;
        }
        // jsonb arrives parsed, but this renders money - never let a shape
        // surprise throw inside the map and blank the whole panel.
        const rows = normalize(data);
        setHits(recentOnly ? rows.slice(0, 5) : rows);
        setTotal(rows[0]?.total_hits ?? rows.length);
        setMoreFailed(false);
      } catch (e) {
        if (alive) {
          setFailed(true);
          reportError(e, 'BBJRecentHits.threw');
        }
      } finally {
        if (alive) setSettledKey(layoutKey);
      }
    })();
    return () => {
      alive = false;
    };
  }, [poolId, readLimit, recentOnly, revision, kindArg, layoutKey]);

  /**
   * The next page, appended.
   *
   * The cursor is the OLDEST row currently held, passed as the pair
   * (awarded_at, payout_id) - a timestamp alone would silently skip a jackpot
   * if two ever shared a microsecond, and on a money surface that is the one
   * failure mode worth two parameters to rule out.
   *
   * A page that fails does NOT clear what is already on screen: the rows the
   * player is reading stay, and the button says the extra ones could not be
   * fetched.
   */
  const loadMore = async () => {
    const held = hits || [];
    const last = held[held.length - 1];
    if (!poolId || !last || loadingMore) return;
    setLoadingMore(true);
    setMoreFailed(false);
    try {
      const { data, error } = await supabase.rpc('fn_bbj_recent_hits', {
        p_pool_id: poolId,
        p_limit: Math.max(limit, 10),
        p_before: last.awarded_at,
        p_before_id: last.payout_id,
        p_kind: kindArg,
      });
      if (error) {
        setMoreFailed(true);
        reportError(error, 'BBJRecentHits.more_failed');
        return;
      }
      const rows = normalize(data);
      if (rows.length > 0) {
        // Guard the append against a duplicate: a jackpot landing between the
        // two calls shifts nothing here (the cursor is anchored to a row, not
        // an offset), but a retry or a double tap could.
        const seen = new Set(held.map((h) => h.payout_id));
        setHits([...held, ...rows.filter((r) => !seen.has(r.payout_id))]);
      }
      if (rows[0]?.total_hits != null) setTotal(rows[0].total_hits);
    } catch (e) {
      setMoreFailed(true);
      reportError(e, 'BBJRecentHits.more_threw');
    } finally {
      setLoadingMore(false);
    }
  };

  /**
   * WHAT A WINNER ROW SHOWS (Dan 2026-11-13): "REMOVE THE BAD BEAT HAND AND
   * LOST TO HAND. JUST SHOW THE HOLE CARDS VS HOLE CARDS AND THE BOARD. (MAKE
   * SURE EACH 'HOLE CARDS' HAS THE PLAYERS NAME UNDER IT.)"
   *
   * So the row draws only what hand_history stored: each player's dealt cards
   * and the board. The derived five-card hands are gone from the row, and with
   * them the per-row bestFive() walk. The hand names the engine recorded stay
   * in the row's accessible name.
   */
  const shown = useMemo(() => {
    return (hits || []).map((hit) => ({
      hit,
      hole: toDeckCards(hit.bad_beat_cards),
      winnerHole: toDeckCards(hit.hand_winner_cards),
      board: toDeckCards(hit.board),
      beatByLabel: titleCase(hit.hand_winner_hand || ''),
      label: titleCase(hit.bad_beat_hand || 'Qualifying Hand'),
    }));
  }, [hits]);

  /**
   * A NULL POOL IS A STATE, NOT A REASON TO DRAW NOTHING.
   *
   * This returned null, so a player who opened the jackpot popup before the
   * pool id resolved — or on a club with no pool row at all — got the header,
   * the tab strip, and an empty box. Indistinguishable from a broken feature,
   * which is exactly how the whole thing gets reported.
   */
  if (!poolId) {
    return (
      <div className="bbj-hits" data-initial-layout="settled">
        <div className="bbj-hits__empty">
          No Jackpot Pool For This Club Yet.
          <span className="bbj-hits__empty-sub">Winners Appear Here Once The Pool Is Running.</span>
        </div>
      </div>
    );
  }

  if (settledKey === layoutKey && failed) {
    return (
      <div className="bbj-hits__empty" data-initial-layout="settled">
        Could Not Load Recent Jackpots. Try Again Shortly.
      </div>
    );
  }

  if (settledKey !== layoutKey || hits === null) {
    return (
      <div className="bbj-hits" data-initial-layout="pending">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="bbj-hits__skeleton" />
        ))}
      </div>
    );
  }

  if (hits.length === 0 && kind === 'mini') {
    /* The example rows below illustrate the MAIN rule (aces full of jacks,
       quad kings); printing them under a "Mini" caption would teach the wrong
       bar. The mini's empty state says so and stops. */
    return (
      <div className="bbj-hits" data-initial-layout="settled">
        <div className="bbj-hits__caption">Mini Bad Beat Jackpot Winners</div>
        <p className="bbj-hits__examplenote">
          No Mini Jackpot Has Been Paid On This Pool Yet. Aces Full Or Better (Hold’em) Or Any Quads
          (Omaha) Losing To Quads Or Better Pays The Mini.
        </p>
      </div>
    );
  }

  if (hits.length === 0) {
    // A stakes tier has to be assumed to show any figure at all; Small (40% of
    // the pool) is the middle of the published ladder. While the pool is still
    // empty there is no honest figure, so the row names the share instead.
    const examplePool = poolAmount > 0 ? jackpotTotalAtPercent(poolAmount, 40) : 0;
    return (
      <div className="bbj-hits" data-initial-layout="settled">
        {/* NOT "Last 3 Bad Beat Jackpot Winners". That is a factual claim that
            this club has paid three jackpots, printed above three invented
            players with plausible dates and a real chip figure. The rows are
            illustrations of the rule; the caption and the per-row tag now say
            so, which is what the doc-comment at the top of this file has
            always claimed was happening. */}
        <div className="bbj-hits__caption">What A Winning Hand Looks Like</div>
        <p className="bbj-hits__examplenote">
          No Jackpot Has Been Paid On This Pool Yet. These Are Examples.
        </p>
        {EXAMPLE_HITS.map((ex) => (
          <div
            className="bbj-hits__row is-example"
            key={ex.id}
            role="img"
            aria-label={`Example Only: ${ex.hand}`}
          >
            <img
              className="bbj-hits__avatar"
              src={getAvatarWithFallback(null, ex.id, ex.name, BBJ_AVATAR_PX)}
              alt=""
              aria-hidden="true"
              loading="lazy"
              width={BBJ_AVATAR_PX}
              height={BBJ_AVATAR_PX}
            />
            <div className="bbj-hits__who">
              <span className="bbj-hits__name">
                {ex.name}
                <span className="bbj-hits__tag">EXAMPLE</span>
              </span>
              <span className="bbj-hits__id">{ex.playerId}</span>
            </div>
            <div className="bbj-hits__hand">
              <div className="bbj-hits__cards">
                {ex.cards.map((card, i) => (
                  <CardImage key={`${ex.id}-${i}`} card={card} size="xs" />
                ))}
              </div>
              <span className="bbj-hits__handname">{ex.hand}</span>
            </div>
            <div className="bbj-hits__right">
              <span className="bbj-hits__amt">
                {examplePool > 0
                  ? `+ ${jackpotChips(jackpotSplit(examplePool, { loser: ex.share, winner: 0 }).loser)}`
                  : 'Bad Beat Share'}
              </span>
              <span className="bbj-hits__when">{ex.dateStr}</span>
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="bbj-hits" data-initial-layout="settled">
      {/* The caption stated a count as though it were the whole history. It is
          a page, so it says which page of what. */}
      {!recentOnly && (
        <div className="bbj-hits__caption">
          {total && total > hits.length
            ? `${kind === 'mini' ? 'Mini ' : ''}Bad Beat Jackpot Winners (${hits.length} Of ${total})`
            : `Last ${hits.length} ${kind === 'mini' ? 'Mini ' : ''}Bad Beat Jackpot ${hits.length === 1 ? 'Winner' : 'Winners'}`}
        </div>
      )}

      {shown.map(({ hit, hole, winnerHole, board, label, beatByLabel }) => {
        // Id first: two players can share a display name, and lighting up the
        // wrong row on a money surface is not a cosmetic mistake.
        const isYou = currentUserId
          ? hit.bad_beat_user_id === currentUserId
          : !!currentUserName &&
            String(hit.bad_beat_name || '').toLowerCase() === currentUserName.toLowerCase();
        const clickable = !!onOpenHand;
        // The event total includes every recipient. Never substitute one player's
        // share or derive historical totals from today's payout percentages.
        // Both figures are the STORED amounts to the cent (Dan 2026-11-09): a
        // 5,022.37 payout read "5K" here and the winner's 2,511.18 read "+2.5K".
        const amount =
          hit.total_payout == null || String(hit.total_payout).trim() === ''
            ? NaN
            : Number(hit.total_payout);
        const amountLabel =
          Number.isFinite(amount) && amount >= 0 ? jackpotChips(amount) : 'Unavailable';
        const share =
          hit.bad_beat_amount == null || String(hit.bad_beat_amount).trim() === ''
            ? NaN
            : Number(hit.bad_beat_amount);
        const shareLabel = Number.isFinite(share) && share >= 0 ? `+${jackpotChips(share)}` : null;
        const gameType = gameTypeLabel(hit.game_variant);
        /* THE STAKES IT WAS HIT AT (Dan 2026-11-13: "IT SHOULD SAY 1/2 PLO OR
           .50/1.00 NLH ... THE STAKES THAT IT WAS HIT AT SHOULD BE DISPLAYED
           AS WELL AS THE GAME"). Read from the hand's own stored blinds and
           printed with the lobby's stakesLabel, so a fixed-limit game reads
           the bet sizes its lobby card reads. No stored blinds, no stakes:
           the game type stands alone, never a guessed level. */
        const blind = (v: number | string | null | undefined) =>
          v == null || String(v).trim() === '' ? NaN : Number(v);
        const sb = blind(hit.small_blind);
        const bb = blind(hit.big_blind);
        const stakes =
          Number.isFinite(sb) && Number.isFinite(bb) && sb >= 0 && bb > 0
            ? stakesLabel(sb, bb, hit.game_variant)
            : null;
        const gameTag = [stakes, gameType].filter(Boolean).join(' ');

        return (
          <div
            className={`bbj-hits__row${isYou ? ' is-you' : ''}${clickable ? ' is-clickable' : ''}`}
            key={hit.payout_id}
            role={clickable ? 'button' : undefined}
            tabIndex={clickable ? 0 : undefined}
            aria-label={
              clickable
                ? `Total Paid Out ${amountLabel}` +
                  (hit.kind === 'mini' ? ' From The Mini Jackpot' : '') +
                  ` For ${hit.bad_beat_name} With ${label}. Jackpot Winner Received ${shareLabel ?? 'Unavailable'}` +
                  (beatByLabel ? `, Beaten By ${hit.hand_winner_name} With ${beatByLabel}` : '') +
                  '. Open The Hand.'
                : undefined
            }
            onClick={clickable ? () => onOpenHand(hit.payout_id) : undefined}
            onKeyDown={
              clickable
                ? (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenHand(hit.payout_id);
                    }
                  }
                : undefined
            }
          >
            <img
              className="bbj-hits__avatar"
              src={getAvatarWithFallback(
                hit.bad_beat_avatar_url,
                /* An anonymous-table hit comes back named by seat with no
                   avatar. The generated monogram's colour is seeded by its
                   seed, so seeding it with the user id would give that
                   player the same signature on every hit and at every
                   ordinary table: seed it with the payout instead. */
                !hit.bad_beat_avatar_url && isAnonymousSeatName(hit.bad_beat_name)
                  ? hit.payout_id
                  : hit.bad_beat_user_id || hit.payout_id,
                hit.bad_beat_name,
                BBJ_AVATAR_PX
              )}
              alt=""
              aria-hidden="true"
              loading="lazy"
              width={BBJ_AVATAR_PX}
              height={BBJ_AVATAR_PX}
            />

            <div className="bbj-hits__who">
              <span className="bbj-hits__name">
                {hit.bad_beat_name}
                {shareLabel ? (
                  <span
                    className="bbj-hits__share"
                    aria-label={`Jackpot Winner Received ${shareLabel}`}
                  >
                    {shareLabel}
                  </span>
                ) : (
                  <span className="bbj-hits__hand-label">Payout Unavailable</span>
                )}
                {isYou && <span className="bbj-hits__you">YOU</span>}
                {hit.kind === 'mini' && (
                  <span className="bbj-hits__mini" title="Mini Bad Beat Jackpot">
                    MINI
                  </span>
                )}
              </span>
              <span className="bbj-hits__id">
                {hit.bad_beat_player_number ? `Player ${hit.bad_beat_player_number}` : ''}
              </span>
              <time className="bbj-hits__when" dateTime={hit.awarded_at}>
                {stamp(hit.awarded_at)}
              </time>
            </div>

            <div className="bbj-hits__hand bbj-hits__hand--versus">
              <HoleCards cards={hole} player={hit.bad_beat_name} />
              <span className="bbj-hits__vs" aria-hidden="true">
                VS
              </span>
              <HoleCards cards={winnerHole} player={hit.hand_winner_name} />
              <div className="bbj-hits__board" role="group" aria-label="Board">
                <span className="bbj-hits__hand-label">Board</span>
                {board.length > 0 ? (
                  <div className="bbj-hits__cards">
                    {board.map((card, i) => (
                      <CardImage key={`${hit.payout_id}-b-${i}`} card={card} size="xs" />
                    ))}
                  </div>
                ) : (
                  <span className="bbj-hits__hand-label">Unavailable</span>
                )}
              </div>
            </div>

            <div className="bbj-hits__right">
              {gameTag && <span className="bbj-hits__gametype">{gameTag}</span>}
              <span className="bbj-hits__total-label">Total Paid Out</span>
              <span className="bbj-hits__amt">{amountLabel}</span>
              {recentOnly && clickable && (
                <span className="bbj-hits__view">
                  View Hand <span aria-hidden="true">›</span>
                </span>
              )}
            </div>
          </div>
        );
      })}

      {!recentOnly && total !== null && hits.length < total && (
        <button
          type="button"
          className="bbj-hits__more"
          onClick={() => void loadMore()}
          disabled={loadingMore}
        >
          {loadingMore
            ? 'Loading'
            : moreFailed
              ? 'Could Not Load More. Tap To Retry'
              : `Show More (${total - hits.length} Older)`}
        </button>
      )}

      {!recentOnly && onOpenHand && (
        <p className="bbj-hits__hint">Tap A Jackpot For Hands And Payouts.</p>
      )}
    </div>
  );
}

/** The stored dealt cards, with the name of the player who held them underneath. */
function HoleCards({ cards, player }: { cards: DeckCard[]; player: string }) {
  const name = player || 'Player';
  return (
    <div className="bbj-hits__hole" role="group" aria-label={`${name} Hole Cards`}>
      <span className="bbj-hits__hand-label">Hole Cards</span>
      {cards.length > 0 ? (
        <div className="bbj-hits__cards">
          {cards.map((card, i) => (
            <CardImage key={i} card={card} size="xs" />
          ))}
        </div>
      ) : (
        <span className="bbj-hits__hand-label">Unavailable</span>
      )}
      <span className="bbj-hits__hole-name">{name}</span>
    </div>
  );
}

export default BBJRecentHits;
