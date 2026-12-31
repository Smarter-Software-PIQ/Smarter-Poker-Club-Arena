/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  TOURNAMENT RANKING HOST — app-root owner of the bust card (2026-08-20)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Sits beside SessionSummaryHost outside <Routes> and splits the same feed:
 *
 *   payload.tournament present  ->  this host renders the RANKING card
 *   payload.tournament absent   ->  SessionSummaryHost renders Session Complete
 *
 * One publisher, two cards, and the split is on the DATA rather than a flag, so
 * a tournament can never fall through to the cash summary and report a chip
 * profit for a seat where chips have no cash value.
 *
 * It lives at the app root for the reason the whole pendingSessionSummary
 * module exists: the player is mid-navigation when the result arrives, and
 * "the lobby" they land on is HomePage, ClubHomePage or ClubLobby depending on
 * where they came from. A route-level mount is torn down under them; this is
 * not.
 *
 * ── PLAY AGAIN IS A SEAT, NOT A LIST (2026-08-29, round 12) ────────────────
 *
 * The card's Play Again used to navigate to the tournaments list and leave
 * the player to find their own next game. For a seat-first game that is a
 * worse answer than the platform can give, because an open game of the same
 * kind is replaced the moment it fills. Since 2026-12-30 Spins are offered it
 * too, and services/playAgain answers it with the same finder an invite link
 * uses: the same game, then the closest one in the same club at the same
 * buy-in, then the list of open games. Nothing is charged by navigation; the
 * seat is only bought at the table's own confirm sheet.
 */

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useUserStore } from '../../stores/useUserStore';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  offersResultReplay,
  dismissSessionSummary,
  peekSessionSummary,
  subscribeSessionSummary,
  type SessionSummaryPayload,
} from '../../services/pendingSessionSummary';
import { supabase } from '../../lib/supabase';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import { usePromptTurn } from '../../lib/promptLane';
import { readLocalSession } from '../../lib/authUtils';
import { reportError } from '../../utils/errorReporter';
/* THE CARD IS LOADED WHEN IT IS NEEDED (2026-10-05). This host mounts at the
   app root, so anything it imports statically is in the chunk every player
   downloads before first paint - and the card is only ever shown after a
   tournament ends. Its reveal and share image put the initial load over the
   320kB gate (321kB measured), so it splits into its own chunk instead; the
   payload that shows it waits the few milliseconds the chunk takes. */
const TournamentRankingCard = lazy(() => import('./TournamentRankingCard'));
/** The first screen settles before an unseen finish is asked for. */
const UNSEEN_FINISH_DELAY_MS = 3_000;
/** A No is repeated for six seconds, one poll apart, until the server has it. */
const REMATCH_DECLINE_ATTEMPTS = 4;
import { arenaAssetUnitCents } from '../../lib/arenaUnitCents';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import { useSessionHandStats } from '../../hooks/useSessionHandStats';
import { useOptionalToast } from '../common/Toast';
import { masterBus } from '../../core/MasterBus';
import {
  isHeadsUpFormat,
  parseRematchAnswer,
  rematchFellThrough,
  rematchIsLive,
  rematchNeedsChips,
  rematchView,
  REMATCH_POLL_MS,
  type RematchAnswer,
  type RematchCardStatus,
} from '../../services/headsUpRematch';

/**
 * A finished game can still read COMPLETING for a moment after the bust card
 * is up; the rematch door answers not_eligible until it reads COMPLETED. Keep
 * asking this long before taking not_eligible as the answer.
 */
const REMATCH_ELIGIBILITY_GRACE_MS = 30_000;

export function TournamentRankingHost() {
  const [payload, setPayload] = useState<SessionSummaryPayload | null>(() => peekSessionSummary());
  const navigate = useNavigate();
  const handStatsTarget = payload?.handStatsTarget;
  const { stats: sessionHands } = useSessionHandStats(
    handStatsTarget?.tableId,
    handStatsTarget?.userId ?? '',
    !!payload?.tournament &&
      !!handStatsTarget &&
      readLocalSession()?.userId === handStatsTarget.userId,
    handStatsTarget?.asOf
  );

  /* One tap only: a double-tap on Play Again while the sibling lookup is in
     flight must not start a second lookup or navigate twice. */
  const playAgainBusyRef = useRef(false);

  useEffect(() => subscribeSessionSummary(setPayload), []);
  const [unseenFinish, setUnseenFinish] = useState<'later' | 'due' | 'asked'>('later');
  // A reload can mount before an expired SSO token finishes refreshing.
  // The existing auth event restores only the newly authenticated owner's cache.
  useMasterBusSubscription('AUTH_STATE_CHANGED', () => {
    setPayload(peekSessionSummary());
    setUnseenFinish('due');
  });

  const close = useCallback(() => dismissSessionSummary(), []);

  // October22: route changes during an exit are not an acknowledgement.
  // Keep the report until its own dismissal or Play Again gesture.

  const tournamentId = payload?.tournament?.tournamentId;

  /* THE CARD WAITS FOR ITS PLAYER, AND ITS STEPS ARE COUNTED (Dan 2026-12-30).
     services/resultCardReceipts, loaded on demand like everything else here. */
  const countsSteps = offersResultReplay(payload?.tournament);
  const recordStep = useCallback(
    (step: 'shown' | 'play_again' | 'dismissed') => {
      if (!tournamentId || !countsSteps) return;
      void import('../../services/resultCardReceipts').then(
        (m) => m.recordResultCardStep(tournamentId, step),
        (err) => reportError(err, 'TournamentRankingHost.receipts_load_failed')
      );
    },
    [tournamentId, countsSteps]
  );
  useEffect(() => recordStep('shown'), [recordStep]);

  const pathnameRef = useRef('');
  pathnameRef.current = useLocation().pathname;
  /* It takes its turn in the prompt lane like every other ask, and keeps it
     while the card it brought back is up: never under a tutorial, never over
     a gate, and no later ask lands on top of it (certificate 52899111466). */
  const unseenTurn = usePromptTurn(
    'unseen-finish',
    unseenFinish === 'due' || (unseenFinish === 'asked' && !!payload?.tournament)
  );
  const mayAsk = unseenFinish === 'due' && unseenTurn.onScreen;
  useEffect(() => {
    if (!mayAsk) return;
    void import('../../services/resultCardReceipts')
      .then((m) => m.restoreUnseenFinish(() => pathnameRef.current.startsWith('/table/')))
      .catch((err) => reportError(err, 'TournamentRankingHost.receipts_load_failed'))
      .finally(() => setUnseenFinish('asked'));
  }, [mayAsk]);
  useEffect(() => {
    // After the first screen has settled: this is never part of opening the app.
    const timer = setTimeout(() => setUnseenFinish('due'), UNSEEN_FINISH_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  /**
   * ═══════════════════════════════════════════════════════════════════════════
   *  THE CARD SAYS WHERE YOU FINISHED (Dan 2026-08-30, round 17)
   * ═══════════════════════════════════════════════════════════════════════════
   *
   * Dan: "THE RESULTS CARD NEEDS TO SAY THE PLACE YOU FINISHED. MINE SHOULD
   * SAY 3RD PLACE." His card said "Finished".
   *
   * The place was not missing — it was EARLY. `tournament_players` for that
   * game reads `position: 3, status: eliminated`, exactly as he said; the
   * engine had recorded it correctly. But the card is published at the instant
   * the player leaves the felt, and on the bust path that is BEFORE the engine
   * has written the row. `finishPlace` is `position || full?.finishPlace ||
   * null`, all three were empty at that moment, and the card renders `place !=
   * null ? ordinal(place) : 'Finished'`. So it printed the fallback and then
   * never asked again.
   *
   * A card that is a few hundred milliseconds early is not a reason to show a
   * player less than the app knows. This asks once the card is up, and briefly
   * retries, because the write is in flight rather than absent. It only ever
   * FILLS IN a missing place — it can never overwrite one the exit already
   * carried, which is the authoritative one when it exists.
   */
  const reportUserId = payload?.tournament?.userId ?? readLocalSession()?.userId;
  const finishSequence = payload?.tournament?.finishSequence;
  /* A heads-up result has exactly two entrants. Only then is the format
     asked, so no other finish ever pays for the rematch's read. */
  const reportIsTwoHanded = payload?.tournament?.entrants === 2;
  const finishPlace = payload?.tournament?.finishPlace;
  const satelliteQualification = Boolean(payload?.tournament?.satelliteQualification);
  useEffect(() => {
    if (!tournamentId) return;
    if (finishPlace != null || satelliteQualification) return; // recorded result is already known
    if (!reportUserId || reportUserId !== readLocalSession()?.userId) return;

    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      /* SETTLEMENT CAN LAG THE FELT BY MINUTES (Burls, Sunday 200 Deep Stack,
         2026-11-01). The bust path tears the table page down before the
         engine's elimination commit - the one write that stamps position AND
         prize - and in that event the commit landed 5s to 213s after the bust
         (median 51s across the paid places). Six looks over 9s gave up more
         than three minutes before the row existed, and the card sat on screen
         reading "Finished, Total Payout 0" the whole time. So: six quick looks
         for the common in-flight commit, then a patient look every 5s for up
         to six minutes - past the worst lag yet measured, with headroom. The
         card prints Pending until this lands (see TournamentRankingCard), so
         it never claims a 0 it cannot know. */
      const BACKFILL_BUDGET_MS = 360_000;
      const backfillStartedAt = Date.now();
      let backfillErrorReported = false;
      for (
        let attempt = 0;
        !cancelled && Date.now() - backfillStartedAt < BACKFILL_BUDGET_MS;
        attempt++
      ) {
        try {
          /* `readLocalSession()` rather than the auth round trip — a house rule
             the pre-push hook enforces, and the better call here anyway: this
             runs on a card already on screen, so the identity is known locally
             and there is no reason to spend a network hop on it inside a retry
             loop. (The hook greps for the banned call as a STRING, so naming it
             here even to say "not this" is enough to trip it — which is the
             same prose-matching trap the source pins in this repo are written
             around.) */
          const uid = readLocalSession()?.userId;
          if (!uid || uid !== reportUserId) return;
          const { data, error } = await runWithRequestDeadline(
            (signal) =>
              supabase
                .from('tournament_players')
                .select('position, prize, bounty_winnings, elimination_sequence')
                .eq('tournament_id', tournamentId)
                .eq('user_id', uid)
                .abortSignal(signal)
                .maybeSingle(),
            { signal: controller.signal }
          );
          if (cancelled) return;
          if (error) throw error;
          const place = Number(data?.position) || 0;
          if (place > 0) {
            if (
              finishSequence !== undefined &&
              (data?.elimination_sequence == null ||
                String(data.elimination_sequence) !== finishSequence)
            )
              return;
            setPayload((prev) =>
              prev &&
              prev.tournament &&
              prev.tournament.finishPlace == null &&
              prev.tournament.tournamentId === tournamentId &&
              (prev.tournament.userId ?? reportUserId) === reportUserId &&
              prev.tournament.finishSequence === finishSequence
                ? {
                    ...prev,
                    tournament: {
                      ...prev.tournament,
                      finishPlace: place,
                      /* The prize follows the place: a card that has just
                         learned the player came 3rd should not still be
                         claiming the 0 it was published with if the row says
                         otherwise. Only ever raises a zero. */
                      prize: prev.tournament.prize || Number(data?.prize) || 0,
                      /* Bounties ride the same commit and the same rule. */
                      bountyWinnings:
                        prev.tournament.bountyWinnings || Number(data?.bounty_winnings) || 0,
                    },
                  }
                : prev
            );
            return;
          }
        } catch (err) {
          if (cancelled) return;
          /* A transient read error must not end the wait - the whole point of
             this loop is outlasting a slow settlement. Report the first,
             keep looking. */
          if (!backfillErrorReported) {
            backfillErrorReported = true;
            reportError(err, 'TournamentRankingHost.finish_place_backfill_failed', {
              tournamentId,
            });
          }
        }
        await new Promise((r) => setTimeout(r, attempt < 6 ? 1500 : 5000));
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [tournamentId, reportUserId, finishSequence, finishPlace, satelliteQualification]);

  /**
   * A SATELLITE BUST WAITS FOR THE SATELLITE (Dan 2026-12-08). Satellite
   * 414b178c showed "19th, Total Payout 0" for a finish settled 40 seconds
   * later as "20th, 2" (the left over). The watch lives in
   * services/satelliteBustWatch, loaded on demand: this host is in the chunk
   * every player downloads before first paint.
   */
  const reportIsSatellite = payload?.tournament?.isSatellite === true;
  useEffect(() => {
    if (!tournamentId || !reportIsSatellite || satelliteQualification) return;
    if (!reportUserId || reportUserId !== readLocalSession()?.userId) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    import('../../services/satelliteBustWatch').then(
      (m) => {
        if (!cancelled) stop = m.watchSatelliteBust(tournamentId, reportUserId, finishSequence);
      },
      (err) => reportError(err, 'TournamentRankingHost.satellite_bust_watch_load_failed')
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [tournamentId, reportIsSatellite, reportUserId, finishSequence, satelliteQualification]);

  /* ═══════════════════════════════════════════════════════════════════════
     HEADS UP REMATCH (Dan 2026-11-08). See src/services/headsUpRematch.ts.

     For a two-seat Sit & Go the card's Play Again asks the opponent for a
     rematch instead of hunting a stranger's game. The database answers every
     question - who may ask, whether both agreed, which empty game and which
     seat - and this host only polls while the card is up. The second Yes buys
     BOTH players back in, in one database transaction, through the ordinary
     buy-in path (or neither, if either cannot pay). When the answer is
     matched this host only opens the new table. Every other answer leaves
     the ordinary Play Again on the card.
     ═══════════════════════════════════════════════════════════════════════ */
  const toast = useOptionalToast();
  const [rematchEligible, setRematchEligible] = useState(false);
  const [rematchStatus, setRematchStatus] = useState<RematchCardStatus | null>(null);
  const [rematchSeconds, setRematchSeconds] = useState<number | null>(null);
  const [rematchReason, setRematchReason] = useState<string | null>(null);
  const [rematchJoining, setRematchJoining] = useState(false);
  /* The finished game's own club: the cashier and lobby a dead end leads to. */
  const rematchClubRef = useRef<string | null>(null);
  const rematchStatusRef = useRef<RematchCardStatus | null>(null);
  rematchStatusRef.current = rematchStatus;
  /* One buy-back-in per report, whatever arrives twice (a poll and the tap's
     own answer can both say matched). */
  const rematchJoinStartedRef = useRef(false);
  const rematchRespondBusyRef = useRef(false);
  const rematchRefusalToldRef = useRef(false);
  const rematchReportKey = tournamentId ? `${reportUserId}:${tournamentId}:${finishSequence}` : '';

  useEffect(() => {
    setRematchEligible(false);
    setRematchStatus(null);
    setRematchSeconds(null);
    setRematchReason(null);
    setRematchJoining(false);
    rematchClubRef.current = null;
    rematchJoinStartedRef.current = false;
    rematchRespondBusyRef.current = false;
    rematchRefusalToldRef.current = false;
  }, [rematchReportKey]);

  const isCurrentRematchReport = useCallback(() => {
    const current = peekSessionSummary()?.tournament;
    return (
      !!current &&
      current.tournamentId === tournamentId &&
      current.finishSequence === finishSequence &&
      (!current.userId || current.userId === readLocalSession()?.userId)
    );
  }, [tournamentId, finishSequence]);

  /**
   * The match is made: the database has ALREADY bought both seats, together,
   * in the one transaction that recorded the second Yes. Nothing is bought
   * here and nothing can be bought twice; the card only opens the new table.
   */
  const openRematch = useCallback(
    (answer: RematchAnswer) => {
      if (rematchJoinStartedRef.current || !answer.tableId) return;
      rematchJoinStartedRef.current = true;
      setRematchJoining(true);
      if (answer.asset === 'diamonds' && typeof answer.diamondsAfter === 'number') {
        masterBus.emit('DIAMOND_BALANCE_CHANGED', {
          newBalance: answer.diamondsAfter,
          delta: -Number(answer.cost ?? 0),
          source: 'tournament_seat_first_buy_in',
        });
      }
      if (!isCurrentRematchReport()) return;
      void import('../../services/tableWarmup')
        .then(({ warmTable }) => warmTable(answer.tableId))
        .catch(() => undefined);
      close();
      navigate(`/table/${answer.tableId}`);
    },
    [isCurrentRematchReport, close, navigate]
  );

  /** A refused buy-back-in: nobody was charged; say why if it was ours. */
  const sayRematchRefusal = useCallback(
    (answer: RematchAnswer) => {
      if (rematchRefusalToldRef.current) return;
      rematchRefusalToldRef.current = true;
      // A chip shortfall is the card's own line, beside the way to the cashier.
      if (!answer.reason || rematchNeedsChips(answer.reason)) return;
      const reason = answer.reason;
      /* The wording lives with the buy-in service, which the first paint must
         not download: it is fetched only when there is a refusal to say. */
      void import('../../services/headsUpRematchRefusal')
        .then(({ rematchRefusalReasonIsKnown, rematchRefusalText }) => {
          if (!rematchRefusalReasonIsKnown(reason)) {
            reportError(
              new Error(`heads_up_rematch buy-in refused: ${reason}`),
              'TournamentRankingHost.rematch_buy_in_refused',
              { tournamentId, reason }
            );
          }
          toast?.error(rematchRefusalText(reason));
        })
        .catch((err) =>
          reportError(err, 'TournamentRankingHost.rematch_refusal_text_failed', { tournamentId })
        );
    },
    [toast, tournamentId]
  );

  const applyRematchAnswer = useCallback(
    (answer: RematchAnswer | null) => {
      if (!answer) return;
      setRematchStatus(answer.status);
      setRematchSeconds(answer.secondsLeft ?? null);
      setRematchReason(answer.reason ?? null);
      if (answer.status === 'matched') openRematch(answer);
      if (answer.status === 'buy_in_refused') sayRematchRefusal(answer);
    },
    [openRematch, sayRematchRefusal]
  );

  /* Is this a heads-up result, and if so, poll the rematch while the card is
     up. One format read; then one state read every REMATCH_POLL_MS until the
     answer is final. Cancelled on unmount and on a new report. */
  useEffect(() => {
    if (!tournamentId) return;
    if (!reportUserId || reportUserId !== readLocalSession()?.userId) return;
    if (!reportIsTwoHanded) return;
    let cancelled = false;
    const controller = new AbortController();
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    (async () => {
      try {
        const { data: origin, error } = await runWithRequestDeadline(
          (signal) =>
            supabase
              .from('tournaments')
              .select('format_contract, max_players, club_id')
              .eq('id', tournamentId)
              .abortSignal(signal)
              .maybeSingle(),
          { signal: controller.signal }
        );
        if (cancelled) return;
        if (error) throw error;
        if (!origin || !isHeadsUpFormat(origin)) return;
        rematchClubRef.current = origin.club_id ?? null;
        setRematchEligible(true);
      } catch (err) {
        if (!cancelled) {
          reportError(err, 'TournamentRankingHost.rematch_format_read_failed', { tournamentId });
        }
        return;
      }
      let errorReported = false;
      const poll = async () => {
        if (cancelled) return;
        try {
          const { data, error } = await runWithRequestDeadline(
            (signal) =>
              supabase
                .rpc('ca_heads_up_rematch_state', { p_source_tournament_id: tournamentId })
                .abortSignal(signal),
            { signal: controller.signal }
          );
          if (cancelled) return;
          if (error) throw error;
          const answer = parseRematchAnswer(data);
          if (answer?.status === 'not_eligible') {
            if (Date.now() - startedAt < REMATCH_ELIGIBILITY_GRACE_MS) {
              timer = setTimeout(poll, REMATCH_POLL_MS);
              return;
            }
            setRematchEligible(false);
            return;
          }
          applyRematchAnswer(answer);
          if (answer && !rematchIsLive(answer.status)) return;
        } catch (err) {
          if (cancelled) return;
          if (!errorReported) {
            errorReported = true;
            reportError(err, 'TournamentRankingHost.rematch_state_read_failed', { tournamentId });
          }
        }
        if (!cancelled) {
          timer = setTimeout(poll, REMATCH_POLL_MS);
        }
      };
      void poll();
    })();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [tournamentId, reportUserId, finishSequence, reportIsTwoHanded, applyRematchAnswer]);

  /** Answer the rematch. Idempotent on the server; one request at a time here. */
  const respondToRematch = useCallback(
    async (accept: boolean): Promise<RematchAnswer | null> => {
      if (!tournamentId || rematchRespondBusyRef.current) return null;
      rematchRespondBusyRef.current = true;
      try {
        const { data, error } = await runWithRequestDeadline((signal) =>
          supabase
            .rpc('ca_heads_up_rematch_respond', {
              p_source_tournament_id: tournamentId,
              p_accept: accept,
            })
            .abortSignal(signal)
        );
        if (error) throw error;
        return parseRematchAnswer(data);
      } catch (err) {
        reportError(err, 'TournamentRankingHost.rematch_respond_failed', { tournamentId, accept });
        return null;
      } finally {
        rematchRespondBusyRef.current = false;
      }
    },
    [tournamentId]
  );

  /**
   * Leaving the card is a No (Dan: both must agree), and it never holds up the
   * close. It is asked again until the server has heard it: a Yes this player
   * already gave would otherwise stand for a minute, and the opponent's answer
   * would buy them into a game they had walked away from. If the match was
   * made first, the seat is already bought, so their table is opened.
   */
  const declineRematchQuietly = useCallback(() => {
    const status = rematchStatusRef.current;
    if (!rematchEligible || rematchJoinStartedRef.current) return;
    if (status !== null && !rematchIsLive(status)) return;
    void (async () => {
      for (let attempt = 0; attempt < REMATCH_DECLINE_ATTEMPTS; attempt++) {
        const answer = await respondToRematch(false);
        if (answer) {
          if (answer.status === 'matched' && answer.tableId) {
            toast?.info('Your Rematch Has Already Started', { vital: true });
            navigate(`/table/${answer.tableId}`);
          }
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, REMATCH_POLL_MS));
      }
    })();
  }, [rematchEligible, respondToRematch, toast, navigate]);

  const dismissCard = useCallback(() => {
    declineRematchQuietly();
    recordStep('dismissed');
    close();
  }, [declineRematchQuietly, recordStep, close]);

  const playAgain = useCallback(() => {
    const requested = payload?.tournament;
    const isCurrentReport = () => {
      const current = peekSessionSummary()?.tournament;
      return (
        !!requested &&
        !!current &&
        current.tournamentId === requested.tournamentId &&
        current.finishSequence === requested.finishSequence &&
        (!requested.userId || requested.userId === readLocalSession()?.userId)
      );
    };
    const leaveFor = (path: string) => {
      if (!isCurrentReport()) return;
      close();
      navigate(path);
    };
    if (!rematchEligible && !offersResultReplay(requested)) {
      const clubId = useUserStore.getState().currentClubId;
      leaveFor(clubId ? `/clubs/${clubId}` : '/');
      return;
    }
    /* Every miss lands on the list of open games. Never a dead end. */
    const openGames = requested?.isSpin ? '/tournaments?type=spin' : '/tournaments';
    if (playAgainBusyRef.current) return;
    playAgainBusyRef.current = true;
    recordStep('play_again');

    void (async () => {
      try {
        if (!tournamentId) return leaveFor(openGames);
        const { findPlayAgainDestination } = await import('../../services/playAgain');
        const next = await findPlayAgainDestination(tournamentId);
        if (!isCurrentReport()) return;
        const { tableId } = next;
        if (tableId) {
          void import('../../services/tableWarmup')
            .then(({ warmTable }) => warmTable(tableId))
            .catch(() => undefined);
        }
        if (next.note) toast?.info(next.note, { vital: true });
        leaveFor(next.path);
      } catch (err) {
        reportError(err, 'TournamentRankingHost.play_again_lookup_failed', { tournamentId });
        leaveFor(openGames);
      } finally {
        playAgainBusyRef.current = false;
      }
    })();
  }, [tournamentId, payload?.tournament, rematchEligible, close, navigate, recordStep, toast]);

  /* The rematch's two plates. Play Again is a Yes while the offer is open;
     once it has fallen through it is the ordinary Play Again above. */
  const rematchCard = rematchView(rematchStatus, rematchSeconds, rematchJoining, rematchReason);
  const rematchExit = rematchCard.exit;
  const rematchPrimary = useCallback(() => {
    const status = rematchStatusRef.current;
    if (rematchJoinStartedRef.current || rematchRespondBusyRef.current) return;
    if (rematchExit) {
      const club = rematchClubRef.current;
      recordStep('dismissed');
      close();
      navigate(club ? `/clubs/${club}${rematchExit === 'cashier' ? '/cashier' : ''}` : '/');
      return;
    }
    if (rematchFellThrough(status)) {
      playAgain();
      return;
    }
    if (status === 'waiting_for_opponent' || status === 'finding_table' || status === 'matched')
      return;
    recordStep('play_again');
    void respondToRematch(true).then((answer) => {
      if (!isCurrentRematchReport()) return;
      if (answer?.status === 'not_eligible' || answer === null) {
        // The door could not take the answer: the ordinary Play Again stands.
        if (answer?.status === 'not_eligible') setRematchEligible(false);
        if (answer === null) playAgain();
        return;
      }
      applyRematchAnswer(answer);
    });
  }, [
    rematchExit,
    playAgain,
    respondToRematch,
    applyRematchAnswer,
    isCurrentRematchReport,
    recordStep,
    close,
    navigate,
  ]);

  const rematchSecondary = useCallback(() => {
    if (rematchJoinStartedRef.current || rematchRespondBusyRef.current) return;
    const cancelling = rematchStatusRef.current === 'waiting_for_opponent';
    void respondToRematch(false).then((answer) => {
      if (!isCurrentRematchReport()) return;
      if (answer) {
        applyRematchAnswer(answer);
        return;
      }
      /* The server never heard it. A No to somebody else's question costs
         nothing unsaid; taking back our own Yes does, because the opponent's
         answer would still buy both seats. So the card keeps waiting and says
         so, and never claims a cancel that did not happen. */
      if (cancelling) toast?.error('Could Not Cancel, Please Try Again');
      else applyRematchAnswer({ status: 'you_declined' });
    });
  }, [respondToRematch, applyRematchAnswer, isCurrentRematchReport, toast]);

  if (!payload?.tournament) return null;
  if (payload.tournament.userId && payload.tournament.userId !== readLocalSession()?.userId)
    return null;

  return (
    <Suspense fallback={null}>
      <TournamentRankingCard
        key={JSON.stringify([reportUserId, tournamentId, finishSequence])}
        result={payload.tournament}
        tableName={payload.tableName}
        /* The payload has always carried these; the card simply never asked for
         them. See the props on TournamentRankingCard. */
        durationSeconds={
          handStatsTarget
            ? sessionHands
              ? Math.max(
                  0,
                  Math.floor(
                    ((sessionHands.throughAt
                      ? Date.parse(sessionHands.throughAt)
                      : handStatsTarget.asOf) -
                      Date.parse(sessionHands.startedAt)) /
                      1000
                  )
                )
              : undefined
            : payload.resultOnly
              ? undefined
              : payload.duration
        }
        handsPlayed={
          handStatsTarget
            ? (sessionHands?.handsPlayed ?? null)
            : payload.resultOnly
              ? undefined
              : payload.handsPlayed
        }
        /* THE GRID THIS EVENT PAID ON (2026-09-20). The payload has carried the
         table's arena asset since the wallet learned the Diamond Arena, and
         `parseArenaIdentity` only ever writes 'diamonds' for a row that
         satisfies all three of the conditions `fn_ca_tournament_unit_cents`
         tests, so the asset on it IS the unit. */
        unitCents={arenaAssetUnitCents(payload.arenaAsset)}
        endedAt={payload.sessionEnd}
        onDismiss={dismissCard}
        onPlayAgain={playAgain}
        rematch={
          rematchEligible
            ? {
                ...rematchCard,
                onPrimary: rematchPrimary,
                onSecondary: rematchSecondary,
              }
            : undefined
        }
      />
    </Suspense>
  );
}

export default TournamentRankingHost;
