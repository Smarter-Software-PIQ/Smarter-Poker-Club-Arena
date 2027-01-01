import GameStanding from '../components/games/GameStanding';
import PageHelp from '../components/help/PageHelp';
import { useLiveBonusGuard } from '../hooks/useLiveBonusGuard';
import {
  pendingBonus,
  clearPendingBonus,
  PriorBonusPending,
} from '../services/diamondBonusRecovery';
import { useSelfHeal, HEAL_RELOAD_AFTER } from '../hooks/useSelfHeal';
import {
  mustPlayHold,
  markAwardUnplayable,
  clearAwardUnplayable,
  PLAY_TO_CONTINUE,
  RESUMING_TITLE,
  RESUMING_DETAIL,
  UNREACHABLE_DETAIL,
  SAVED_DETAIL,
} from '../utils/diamondSpinsHold';
import { useAutoSettle, useStandingRefresh } from '../hooks/useAutoSettle';
import { useRefusedAward } from '../hooks/useRefusedAward';
import { useBonusBudget } from '../hooks/useBonusBudget';
import { useEarnedBonus } from '../hooks/useEarnedBonus';
import DiamondSpinsTabs from '../components/games/DiamondSpinsTabs';
import BonusCompletion from '../components/games/BonusCompletion';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuthUser } from '../hooks/useAuthUser';
import { GameConsole, GamePanel } from '../components/games/GameConsole';
import BonusSetup, { PlinkoDropSelector } from '../components/games/BonusSetup';
import { useGameCooldown } from '../hooks/useGameCooldown';
import PlinkoBoard from '../components/plinko/PlinkoBoard';
import { useMeasuredWidth } from '../hooks/useMeasuredWidth';
import DiamondGamesService, { type GameState } from '../services/DiamondGamesService';
import {
  DiamondBonusService,
  BonusRefusal,
  BonusUnreadable,
  parsePlinkoBonus,
  parsePlinkoProgress,
  type PlinkoProgress,
  type BonusStart,
  type PlinkoBonus,
} from '../services/DiamondBonusService';
import {
  PLINKO_MAX_DROPS,
  bonusTotal,
  earnedReceiptBudget,
  bonusWalletDebit,
  gameChips,
  plinkoDrops,
  validBonusBudget,
  validPlinkoBudget,
} from '../utils/bonusGameBudget';
import { PLINKO_TABLES, diamondBonusFloor, plinkoTableForFloor } from '../utils/diamondBonusPayout';
import { diamondGameTitle } from '../utils/diamondGameTitles';
import { randomClientSeed, hmacSha256Hex, sha256Hex } from '../utils/wheelFairness';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { reportError } from '../utils/errorReporter';
import { triggerHaptic } from '../services/HapticService';
import { multiplierLabel } from '../utils/diamondGamesFairness';
import { roundedCents } from '../utils/diamondChoiceMath';
import styles from './diamondGames.module.css';
import plinkoStyles from './diamondPlinko.module.css';
// The real game pages install the scene-health writer; the test page never does.
import { installDiamondSceneRecorder } from '../services/DiamondSceneRecorder';

installDiamondSceneRecorder();

/** What the page says while it mends something by itself. */
const RECONNECTING = 'Reconnecting To Plinko';
const CHECKING_ENTRY = 'Checking Your Entry';
const PREPARING_TICKET = 'Preparing Your Ticket';
export default function DiamondPlinkoPage() {
  const { user } = useAuthUser();
  const { clubId } = useParams();
  return <DiamondPlinkoGame key={`${user?.id ?? ''}:${clubId ?? ''}`} />;
}
function DiamondPlinkoGame() {
  const { clubId } = useParams();
  const { user } = useAuthUser();
  const navigate = useNavigate();
  const [uuid, setUuid] = useState<string | null>(null);
  const [legacyState, setState] = useState<GameState | null>(null);
  const [quotedAmount, setQuotedAmount] = useState<number | null>(null);
  const [selectedBudget, setBudget] = useBonusBudget(clubId, 'plinko');
  const earned = useEarnedBonus(uuid, 'plinko', selectedBudget);
  const budget = earned.budget;
  // A won game opens straight on the drop selector; only the player's tap on
  // Drop Diamonds starts play (R9). Double Diamonds is retired (Dan 2026-10-16).
  const state = (earned.gameState as GameState | null) ?? legacyState;
  const [ticket, setTicket] = useState<{ id: string; hash: string } | null>(null);
  const [seed, setSeed] = useState(randomClientSeed);
  const [result, setResult] = useState<PlinkoBonus | PlinkoProgress | null>(null);
  const [completionId, setCompletionId] = useState<string | null>(null);
  const [landed, setLanded] = useState(0);
  /** How many of the sealed drops the player has released onto the board. */
  const [released, setReleased] = useState(0);
  const [burst, setBurst] = useState<{ id: string; from: number; to: number } | null>(null);
  const [alreadyLanded, setAlreadyLanded] = useState(0);
  const [progressChecked, setProgressChecked] = useState(false);
  /** A sealed batch is still coming down until every one of its drops has landed. */
  const incremental = result && 'complete' in result ? result : null;
  const totalDrops = incremental?.total_count ?? result?.drops.length ?? 0;
  const animating = result !== null && (landed < totalDrops || incremental?.complete === false);
  const allReleased = result !== null && released >= totalDrops;
  const releaseRequest = useRef<{ requestId: string; all: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // A wager whose answer never arrived. The page settles it on its own
  // schedule (useAutoSettle); the player is never asked to check anything.
  const [uncertain, setUncertain] = useState(false);
  const [settleAttempts, setSettleAttempts] = useState(0);
  // The server answered the saved wager BONUS_SENDS_PER_REQUEST times and this
  // browser could verify none of the answers. It stays saved (money may have
  // moved) and nothing more is sent for it from this document. The page mends
  // it by itself (owner ruling 2026-12-22): it refreshes once, which brings a
  // newer build and replays the saved wager against its own ticket, and after
  // that it reads the award until the server's own receipt answers.
  const [saved, setSaved] = useState(false);
  // The server's receipt for a finished award could not be read here.
  const [unreadable, setUnreadable] = useState(false);
  // A release of a drop in hand that got no answer. The same request goes
  // again by itself; the player is never asked to tap again to check it.
  const [releaseFailures, setReleaseFailures] = useState(0);
  // The server refused a ticket that could no longer open a batch and charged
  // nothing, so the same wager goes again on a fresh ticket - once per press.
  const [restartOwed, setRestartOwed] = useState(false);
  // A read or a ticket deal that failed is tried again by the page itself,
  // on the same schedule as a saved wager. Nobody is told to refresh.
  const [loadFailures, setLoadFailures] = useState(0);
  const [loadTry, setLoadTry] = useState(0);
  const [quoteFailures, setQuoteFailures] = useState(0);
  const [quoteTry, setQuoteTry] = useState(0);
  const [ticketFailures, setTicketFailures] = useState(0);
  const [ticketTry, setTicketTry] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [verified, setVerified] = useState<boolean | null>(null);
  const [waitSeconds, setWaitSeconds] = useGameCooldown();
  const live = useRef(true),
    busyRef = useRef(false),
    generation = useRef(0);
  const held = useRef<BonusStart | null>(null);
  // The exact wager the server refused for its ticket alone. It goes again,
  // unchanged but for the fresh ticket: never rebuilt from what the page
  // happens to show by then (another award, another Double Down answer).
  const owed = useRef<BonusStart | null>(null);
  const [stageRef, width] = useMeasuredWidth<HTMLDivElement>(300);
  const total = bonusTotal(budget);
  const chosenDrops = plinkoDrops(budget);
  const receiptBudget = result
    ? earnedReceiptBudget(result as unknown as Record<string, unknown>)
    : null;
  const award = result ? receiptBudget?.award : budget.award;
  const boost = award?.boostMultiplier === 2 ? 2 : 1;
  const isSuper = boost === 2;
  // What the player paid for this stake: the spin entry plus whatever Double
  // Diamonds added on top of the funded base. Mirrors fn_diamond_game_paid_diamonds.
  const paidDiamonds = award ? award.entryDiamonds + (total - award.entryDiamonds * boost) : total;

  const quotedBet = state?.bets.find((bet) => bet.bet_diamonds === total);
  // THE BOARD FOLLOWS THE FLOOR (contract 4). The server's own quote names it
  // for an award; for ordinary play the page computes the same two functions
  // the server runs - the floor this stake seals, then the open board whose
  // lowest slot carries it. It used to fall back to the board the BOOST named,
  // which for ordinary play is Diamond (5), closed on 2026-09-21: no open board
  // matched, so an ordinary entry could not be dealt at all.
  const entryRate = state?.config?.diamonds_per_chip;
  const entryFloor = (() => {
    if (!entryRate || !total) return null;
    try {
      return diamondBonusFloor(total / entryRate, boost, award ? paidDiamonds : total, entryRate);
    } catch {
      return null;
    }
  })();
  const legacyBoards = Boolean(
    state?.tables.length && state.tables.every((board) => board.version < 7)
  );
  const wantedVersion =
    earned.quote?.plinkoTable ??
    (entryRate && entryFloor !== null
      ? plinkoTableForFloor(total / entryRate, entryFloor, legacyBoards)
      : null);
  const table = (state?.tables ?? []).find(
    (option) =>
      option.version === wantedVersion &&
      (!quotedBet || (quotedBet.playable && quotedBet.cap_cents >= option.max_multiplier_cents))
  );
  // Each visible path is the last real drop in a consecutive group. Both
  // counters advance to that group's actual receipt position when it lands.
  const burstCounts = useMemo(() => {
    if (!burst || burst.id !== result?.id) return null;
    const remaining = burst.to - burst.from;
    return Array.from({ length: 6 }, (_, i) => burst.from + Math.ceil(((i + 1) * remaining) / 6));
  }, [burst, result?.id]);
  const receiptKey = result ? Number.parseInt(result.id.slice(0, 8), 16) : 0;
  const paths = useMemo(() => {
    if (!result) return null;
    if (burstCounts) return burstCounts.map((count) => result.drops[count - 1].path_bits);
    return result.drops.slice(alreadyLanded, released).map((ball) => ball.path_bits);
  }, [result, released, alreadyLanded, burstCounts]);

  const startBurst = (id: string, from: number, to: number, all: boolean) => {
    setBurst(all && window.innerWidth <= 640 && to - from > 12 ? { id, from, to } : null);
  };
  const painted =
    result && animating
      ? result.multipliers_cents
      : (table?.multipliers_cents ??
        result?.multipliers_cents ??
        (wantedVersion === null ? undefined : PLINKO_TABLES[wantedVersion]?.multipliersCents) ??
        []);
  // What the server's own state says about dropping now. Deliberately without
  // the entry quote, which blinks off during every drop and must not count as
  // the server changing its mind.
  const stateBlocked =
    !earned.ready ||
    !validPlinkoBudget(budget) ||
    !state?.available ||
    state.frozen ||
    !state.player?.is_member ||
    state.player.spendable < bonusWalletDebit(budget) ||
    !table ||
    (!earned.award &&
      state.player.rounds_today >= (state.config?.max_rounds_per_player_per_day ?? 0)) ||
    waitSeconds > 0;
  const blocked = !progressChecked || stateBlocked || (!earned.award && quotedAmount !== total);
  const refusal = useRefusedAward(earned.award?.id, stateBlocked);
  /** One place decides what a refusal means; the drop and the replay both land here. */
  const settleRefusal = (e: BonusRefusal, refused: BonusStart | null) => {
    if (e.ticketGone && refused) {
      // Only the ticket was refused and nothing was charged: the same wager
      // goes again on a fresh ticket, by itself.
      owed.current = refused;
      setRestartOwed(true);
      return;
    }
    // Anything else: read the award again so the page shows why, and let go of
    // the player until the server's reasons change.
    refusal.refuse(refused?.budget.award?.id);
    void earned.refresh();
  };
  /** The chips this game pays whatever the drops do, shown before Start. */
  const guaranteedChips = (() => {
    if (result)
      return Math.max(result.minimum_payout_chips ?? 0, result.wheel_minimum_payout_chips ?? 0);
    if (earned.quote) return earned.quote.minimumPayoutChips;
    if (earned.required || earned.award || earned.loading) return null;
    return entryFloor;
  })();

  const newTicket = useCallback(async () => {
    const next = await DiamondGamesService.commit('plinko');
    if (
      !next.ok ||
      !/^[a-f0-9]{64}$/.test(next.server_seed_hash) ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(next.commit_id)
    )
      throw new Error(next.error ?? 'The Ticket Could Not Be Loaded');
    if (live.current) {
      setTicket({ id: next.commit_id, hash: next.server_seed_hash });
      // A fresh player seed for every ticket, chosen after its hash is on
      // screen, so no dealt seed can have been picked knowing the player's
      // (fairness audit 2026-09-21). An owed wager keeps its own seed.
      if (!owed.current) setSeed(randomClientSeed());
    }
  }, []);
  /** Reads the game and quotes the entry. Every read clears the quote before
   * it asks, so the latest read owns the quote, whoever made it (the quote's
   * own effect, the read after a drop, a replay): its answer is the quote, and
   * its failure is counted here and read again on the quote's schedule below.
   * A read overtaken by a newer one counts for nothing. */
  const load = useCallback(
    async (id: string, amount: number) => {
      const g = ++generation.current;
      setQuotedAmount(null);
      let next: GameState;
      try {
        next = await DiamondGamesService.getState(id, 'plinko', Math.min(amount, 5000));
      } catch (error) {
        if (live.current && g === generation.current) setQuoteFailures((count) => count + 1);
        throw error;
      }
      if (live.current && g === generation.current) {
        setState(next);
        setQuotedAmount(amount);
        setQuoteFailures(0);
        setWaitSeconds(next.player?.seconds_until_next ?? 0);
      }
    },
    [setWaitSeconds]
  );
  useEffect(() => {
    live.current = true;
    let cancelled = false;
    (async () => {
      if (!clubId) return;
      try {
        const id = await resolveClubUUID(clubId);
        if (cancelled) return;
        setUuid(id);
        const pending = pendingBonus(user?.id ?? '', id, 'plinko');
        if (pending) {
          // Replayed by useAutoSettle; a ticket follows once it is settled.
          held.current = pending;
          setBudget(pending.budget);
          setSeed(pending.seed);
          setUncertain(true);
          setTicket(null);
        }
        if (!pending) {
          const progress = await DiamondBonusService.plinkoProgress(id);
          if (cancelled) return;
          if (progress) {
            setResult(progress);
            setSeed(progress.client_seed);
            setReleased(progress.released_count);
            setAlreadyLanded(progress.released_count);
            setLanded(progress.released_count);
          }
        }
        setProgressChecked(true);
        // The ticket is dealt by its own effect once the club is known.
        setLoadFailures(0);
        setError((current) => (current === RECONNECTING ? null : current));
      } catch (e) {
        reportError(e, 'DiamondPlinkoPage.load');
        if (!cancelled) {
          setError(RECONNECTING);
          setLoadFailures((count) => count + 1);
        }
      }
    })();
    return () => {
      cancelled = true;
      live.current = false;
      generation.current++;
    };
  }, [clubId, user?.id, setBudget, loadTry]);
  useAutoSettle(loadFailures > 0, loadFailures, async () => {
    setLoadTry((count) => count + 1);
    return true;
  });
  useEffect(() => {
    if (!uuid || !validBonusBudget(budget) || earned.loading || earned.required) return;
    let cancelled = false;
    // A failure is counted by load itself, whichever read it was.
    load(uuid, total)
      .then(() => {
        if (cancelled || !live.current) return;
        setError((current) => (current === CHECKING_ENTRY ? null : current));
      })
      .catch((e) => {
        reportError(e, 'DiamondPlinkoPage.quote');
        if (cancelled || !live.current) return;
        setError(CHECKING_ENTRY);
      });
    return () => {
      cancelled = true;
    };
  }, [uuid, total, budget.base, earned.loading, earned.required, load, quoteTry]);
  useAutoSettle(quoteFailures > 0, quoteFailures, async () => {
    setQuoteTry((count) => count + 1);
    return true;
  });
  useEffect(() => {
    if (earned.gameState)
      setWaitSeconds((earned.gameState as GameState).player?.seconds_until_next ?? 0);
  }, [earned.gameState, setWaitSeconds]);

  useEffect(() => {
    if (
      !progressChecked ||
      !earned.recoveredResult ||
      result ||
      animating ||
      // A wager still being replayed answers for itself. One the page has
      // stopped sending is answered here, by the server's own receipt.
      (uncertain && !saved)
    )
      return;
    try {
      const receipt = parsePlinkoBonus(earned.recoveredResult);
      const kept = held.current;
      if (saved && kept) {
        // Only the receipt of the award that wager was for settles it.
        if (!receipt.award_id || receipt.award_id !== kept.budget.award?.id) return;
        clearPendingBonus(user?.id ?? '', kept);
        held.current = null;
        setUncertain(false);
        setSaved(false);
        setSettleAttempts(0);
        setError(null);
      }
      setResult(receipt);
      setReleased(receipt.drops.length);
      setLanded(receipt.drops.length);
      setCompletionId(receipt.id);
      setUnreadable(false);
    } catch (error) {
      reportError(error, 'DiamondPlinkoPage.awardRecovery');
      // Not a dead end: the page refreshes itself once (a newer build reads a
      // newer receipt) and then says plainly that the prize is booked.
      setUnreadable(true);
    }
  }, [progressChecked, earned.recoveredResult, result, animating, uncertain, saved, user?.id]);

  /** The tap on Drop Diamonds is the first drop; each further ball is the player's own release. */
  const accept = (next: PlinkoBonus | PlinkoProgress, animate: boolean, all = false) => {
    const done = !('complete' in next) || next.complete;
    if (done) earned.consume(next.award_id);
    startBurst(next.id, 0, next.drops.length, animate && all);
    setResult(next);
    setAlreadyLanded(animate ? 0 : next.drops.length);
    setCompletionId(done ? next.id : null);
    setLanded(animate ? 0 : next.drops.length);
    setReleased(
      animate && !all && !('complete' in next) ? Math.min(1, next.drops.length) : next.drops.length
    );
    held.current = null;
    setUncertain(false);
    setTicket(null);
    setError(null);
    if (uuid && !earned.required)
      void load(uuid, total).catch((e) => reportError(e, 'DiamondPlinkoPage.after'));
  };
  /** Stop sending a saved wager whose answers will not verify and read the
   * game again. The page then mends it by itself: see `saved` above. */
  const keepForNextVisit = (id: string) => {
    setSaved(true);
    setError(null);
    void earned.refresh();
    if (!earned.required)
      void load(id, validBonusBudget(budget) ? total : 100).catch((readError) =>
        reportError(readError, 'DiamondPlinkoPage.saved')
      );
  };
  /** Drops the batch the page shows, or - given `resend` - re-sends exactly the
   * wager the server refused for its ticket, on the ticket now in hand. */
  const play = async (resend?: BonusStart, all = false) => {
    if (!uuid || !ticket || busyRef.current || (!resend && blocked) || animating || uncertain)
      return;
    busyRef.current = true;
    generation.current++;
    setQuotedAmount(null);
    setBusy(true);
    setError(null);
    setVerified(null);
    // An emptied "Your Seed" is not a decision the player made about this
    // batch: the service refuses a blank seed before anything is sent, and
    // that refusal reads to the page exactly like the server's own. The page
    // deals itself a seed instead, and shows the one the drops were sent with,
    // so Bonus Proof still names what was actually used. A resend keeps its
    // own seed, because it is the same wager going again.
    const sent = seed.trim() ? seed : randomClientSeed();
    if (!resend && sent !== seed) setSeed(sent);
    const request: BonusStart = resend
      ? { ...resend, commitId: ticket.id, serverSeedHash: ticket.hash }
      : {
          clubId: uuid,
          game: 'plinko' as const,
          budget: { ...budget },
          commitId: ticket.id,
          serverSeedHash: ticket.hash,
          seed: sent,
          tableVersion: table!.version,
          ...(budget.award ? { plinkoRelease: { all, requestId: crypto.randomUUID() } } : {}),
        };
    held.current = request;
    try {
      const raw = await DiamondBonusService.start(request, user?.id ?? '');
      const next = request.plinkoRelease ? parsePlinkoProgress(raw) : parsePlinkoBonus(raw);
      if (live.current) accept(next, true, request.plinkoRelease?.all ?? all);
    } catch (e) {
      reportError(e, 'DiamondPlinkoPage.start');
      if (live.current) {
        if (e instanceof PriorBonusPending) {
          // Another tab's wager is still saved: it settles first, by itself.
          held.current = e.prior;
          setBudget(e.prior.budget);
          setUncertain(true);
          setSettleAttempts(0);
          setError('Settling Your Previous Bonus First');
        } else if (e instanceof BonusRefusal) {
          // Nothing was charged. The ticket is spent either way, so a fresh
          // one is dealt; when the ticket itself was the refusal the same
          // wager is sent again on it.
          const refused = held.current;
          held.current = null;
          setUncertain(false);
          setTicket(null);
          setError(e.message);
          settleRefusal(e, refused);
          // This start cleared the entry quote. Read it again, so the next
          // drop is not held on it until someone refreshes.
          if (!earned.required) setQuoteTry((count) => count + 1);
        } else if (e instanceof BonusUnreadable && e.final) {
          setUncertain(true);
          keepForNextVisit(uuid);
        } else {
          // The answer never arrived. The saved wager is replayed by
          // useAutoSettle until the server says what happened.
          setUncertain(true);
          setSettleAttempts(0);
          setError('Settling Your Bonus');
        }
      }
    } finally {
      busyRef.current = false;
      if (live.current) setBusy(false);
    }
  };
  const check = async (): Promise<boolean> => {
    if (!uuid || busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      if (held.current && uncertain) {
        const request = held.current;
        const raw = await DiamondBonusService.start(request, user?.id ?? '');
        const next = request.plinkoRelease ? parsePlinkoProgress(raw) : parsePlinkoBonus(raw);
        if (!live.current) return true;
        accept(next, false);
      }
      if (!live.current) return true;
      await earned.refresh();
      if (!earned.required) await load(uuid, validBonusBudget(budget) ? total : 100);
      if (live.current) {
        setError(null);
        setSettleAttempts(0);
      }
    } catch (e) {
      reportError(e, 'DiamondPlinkoPage.check');
      if (live.current) {
        if (e instanceof BonusRefusal) {
          const refused = held.current;
          held.current = null;
          setUncertain(false);
          setSettleAttempts(0);
          setTicket(null);
          setError(e.message);
          settleRefusal(e, refused);
        } else if (e instanceof BonusUnreadable && e.final) {
          keepForNextVisit(uuid);
        } else if (held.current) {
          // Not an answer: the page tries again on its own schedule.
          setSettleAttempts((count) => count + 1);
          setError('Settling Your Bonus');
        } else {
          // The replay above answered and accept() let the wager go; what
          // failed is the entry read that follows it, which counts itself and
          // is read again on the quote's own schedule. Nothing is in flight,
          // so the page must not say it is settling over a booked receipt.
          setSettleAttempts(0);
          setError(CHECKING_ENTRY);
        }
      }
    } finally {
      busyRef.current = false;
      if (live.current) setBusy(false);
    }
    return true;
  };
  useAutoSettle(uncertain && !saved, settleAttempts, check);
  // A wager the server refused for its ticket alone is sent again on the
  // fresh ticket, once, without the player pressing Drop twice.
  const playRef = useRef(play);
  playRef.current = play;
  const restarts = useRef(0);
  useEffect(() => {
    // The owed wager is re-sent as it was; only the server decides whether it
    // can still start (a refusal now settles like any other).
    if (!restartOwed || !ticket || uncertain || busy || animating) return;
    setRestartOwed(false);
    const wager = owed.current;
    owed.current = null;
    if (!wager || restarts.current >= 2) return;
    restarts.current += 1;
    void playRef.current(wager);
  }, [restartOwed, ticket, uncertain, busy, animating]);
  // THE GAME THIS PAGE OWES CANNOT START RIGHT NOW, by the server's own state.
  // The page says so plainly, lets go of the player, and reads again by itself
  // until it can (owner ruling 2026-12-22). A game the player can start, or
  // one with no award behind it, has no reason here.
  const cannotReason =
    !earned.award || result || !state
      ? null
      : state.frozen
        ? 'Paused For The Maintenance Break'
        : !state.available
          ? 'Plinko Is Not Open Right Now'
          : !state.player?.is_member
            ? 'Join The Club To Play'
            : state.player.spendable < bonusWalletDebit(budget)
              ? 'Waiting On Diamonds'
              : !table
                ? 'The Plinko Board Is Not Open Right Now'
                : null;
  // The longest run of failed tries. Past HEAL_RELOAD_AFTER the page refreshes
  // itself once, and after that says plainly that it cannot reach the game.
  const releaseHold = useRef<(() => void) | undefined>(undefined);
  const heal = useSelfHeal(
    `plinko:${clubId ?? ''}`,
    Math.max(
      loadFailures,
      quoteFailures,
      ticketFailures,
      settleAttempts,
      releaseFailures,
      earned.failures,
      saved || unreadable ? HEAL_RELOAD_AFTER : 0
    ),
    () => releaseHold.current?.()
  );
  // A paused game comes back by itself: after the break, when the game opens
  // again, when the connection returns, and when a saved wager is answered.
  useStandingRefresh(
    (Boolean(state?.frozen) || Boolean(cannotReason) || saved || heal.unreachable) &&
      !busy &&
      !animating &&
      (!uncertain || saved),
    () => {
      void earned.refresh();
      if (!earned.required) setQuoteTry((count) => count + 1);
    }
  );
  // A refused ticket is replaced without a press.
  useEffect(() => {
    if (ticket || uncertain || animating || !uuid) return;
    let cancelled = false;
    newTicket()
      .then(() => {
        if (cancelled || !live.current) return;
        setTicketFailures(0);
        setError((current) => (current === PREPARING_TICKET ? null : current));
      })
      .catch((e) => {
        reportError(e, 'DiamondPlinkoPage.redeal');
        if (cancelled || !live.current) return;
        setError(PREPARING_TICKET);
        setTicketFailures((count) => count + 1);
      });
    return () => {
      cancelled = true;
    };
  }, [ticket, uncertain, animating, uuid, newTicket, ticketTry]);
  useAutoSettle(ticketFailures > 0 && !ticket && !uncertain, ticketFailures, async () => {
    setTicketTry((count) => count + 1);
    return true;
  });
  /** Every released drop has landed. With drops still in hand, the board waits
   * for the player. The next ticket is dealt by its own effect once they have. */
  const landedAll = () => {
    if (!result || released < result.drops.length) return;
    setLanded(result.drops.length);
  };
  /** The player's own release of the next ball, or of every ball still in hand. */
  const release = async (all: boolean) => {
    if (!result || allReleased || busyRef.current) return;
    if (!incremental || !incremental.award_id) {
      // Historical batches were fully settled before their first animation.
      startBurst(result.id, released, totalDrops, all);
      setReleased(all ? totalDrops : Math.min(totalDrops, released + 1));
      return;
    }
    const request = releaseRequest.current ?? { requestId: crypto.randomUUID(), all };
    releaseRequest.current = request;
    busyRef.current = true;
    setBusy(true);
    try {
      const next = await DiamondBonusService.releasePlinko(
        incremental.award_id,
        request.requestId,
        request.all
      );
      if (!live.current) return;
      if (
        next.id !== incremental.id ||
        next.commit_id !== incremental.commit_id ||
        next.server_seed_hash !== incremental.server_seed_hash ||
        next.released_count < released ||
        next.diamonds_per_drop !== incremental.diamonds_per_drop ||
        next.table_version !== incremental.table_version ||
        incremental.drops.some(
          (ball, i) =>
            next.drops[i]?.path_bits !== ball.path_bits ||
            next.drops[i]?.payout_chips !== ball.payout_chips
        )
      )
        throw new Error('The Plinko Release Could Not Be Verified');
      startBurst(next.id, released, next.released_count, request.all);
      setResult(next);
      setReleased(next.released_count);
      if (next.complete) {
        earned.consume(next.award_id);
        setCompletionId(next.id);
      }
      releaseRequest.current = null;
      setReleaseFailures(0);
      setError(null);
    } catch (cause) {
      if (!live.current) return;
      if (cause instanceof BonusRefusal) {
        releaseRequest.current = null;
        setReleaseFailures(0);
        setError(cause.message);
      } else {
        // The request keeps its id, so the retry below confirms this same
        // drop and can never release a second one.
        setReleaseFailures((count) => count + 1);
        setError('Confirming Your Drop');
      }
      reportError(cause, 'DiamondPlinkoPage.release');
    } finally {
      busyRef.current = false;
      if (live.current) setBusy(false);
    }
  };
  // A release that got no answer is confirmed by the page, on the same
  // schedule as every other retry here, with the same request id.
  const releaseRef = useRef(release);
  releaseRef.current = release;
  useAutoSettle(releaseFailures > 0, releaseFailures, async () => {
    const owedRelease = releaseRequest.current;
    if (!owedRelease) {
      setReleaseFailures(0);
      return true;
    }
    if (busyRef.current) return false;
    await releaseRef.current(owedRelease.all);
    return true;
  });
  const verify = async () => {
    if (!result || !result.server_seed || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      let matches = (await sha256Hex(result.server_seed)) === result.server_seed_hash;
      for (const ball of result.drops) {
        if (!live.current) return;
        const hash = await hmacSha256Hex(
          result.server_seed,
          `${result.client_seed}:${result.nonce}:drop:${ball.index}`
        );
        const bits =
          Number.parseInt(hash.slice(0, 2), 16) | (Number.parseInt(hash.slice(2, 4), 16) << 8);
        let slot = 0;
        for (let i = 0; i < 16; i++) slot += (bits >> i) & 1;
        const rounding = await hmacSha256Hex(
          result.server_seed,
          `${result.client_seed}:${result.nonce}:rounding:${ball.index}`
        );
        const cents = roundedCents(
          BigInt(result.diamonds_per_drop) * BigInt(ball.multiplier_cents),
          BigInt(result.diamonds_per_chip),
          BigInt(`0x${rounding.slice(0, 12)}`)
        );
        if (
          bits !== ball.path_bits ||
          slot !== ball.slot ||
          Number(cents) !== Math.round(ball.payout_chips * 100)
        ) {
          matches = false;
          break;
        }
      }
      if (live.current) setVerified(matches);
    } catch (e) {
      reportError(e, 'DiamondPlinkoPage.verify');
      if (live.current) setVerified(false);
    } finally {
      busyRef.current = false;
      if (live.current) setBusy(false);
    }
  };
  // A WON GAME IS PLAYED BEFORE THE PLAYER LEAVES (owner ruling 2026-12-22).
  // The hold is on from the moment the page opens until it knows there is no
  // game owed: while the award is being read, while a ticket is being dealt,
  // while the page reconnects, and for as long as the game is unplayed or in
  // flight. It lets go only when the game cannot start (cannotReason, or an
  // award the server refused), or when the page has refreshed itself and still
  // cannot reach the game: a player is never trapped on a game that cannot be
  // played.
  // Until the award is read, a page opened from the wheel's Play Game holds:
  // the address names the game it owes. A plain visit holds once it knows.
  const awardOwed =
    (Boolean(earned.award) && !result) ||
    (earned.requested && !result && (earned.loading || Boolean(earned.error)));
  // A wager the page has stopped sending keeps the plate shut, so it cannot
  // hold the player either: that game cannot be played from this document.
  const cannotPlay = Boolean(cannotReason) || refusal.refused || saved;
  const holding = mustPlayHold({
    inFlight: busy || animating || (uncertain && !saved),
    owed: awardOwed,
    cannotPlay,
    unreachable: heal.unreachable,
  });
  const releaseGuard = useLiveBonusGuard(holding, () => {
    // Contract 7: every drop is on its way down and nothing is left to press.
    const playingOut = incremental?.payout_version === 5 && allReleased;
    if (!playingOut) setError(PLAY_TO_CONTINUE);
  });
  releaseHold.current = releaseGuard;
  // The wheel holds its own exits for this award; it reads here whether the
  // game can be played at all.
  const awardId = earned.award?.id;
  useEffect(() => {
    if (!awardId) return;
    if (cannotPlay || heal.unreachable) markAwardUnplayable(awardId);
    else clearAwardUnplayable(awardId);
  }, [awardId, cannotPlay, heal.unreachable]);
  const standing = animating
    ? null
    : heal.unreachable
      ? {
          tone: 'paused' as const,
          title: 'Cannot Be Reached Right Now',
          detail: UNREACHABLE_DETAIL,
        }
      : cannotReason
        ? { tone: 'paused' as const, title: cannotReason, detail: SAVED_DETAIL }
        : uncertain || saved || unreadable || restartOwed || heal.resuming
          ? { tone: 'resuming' as const, title: RESUMING_TITLE, detail: RESUMING_DETAIL }
          : null;
  const droppedChips = result
    ? result.drops
        .slice(0, landed)
        .reduce((sum, ball) => sum + Math.round(ball.payout_chips * 100), 0) / 100
    : 0;
  // Every drop has landed, so the booked figure is the receipt: a Super batch
  // whose drops fell short is topped up to its guarantee, and that is what paid.
  const settled = Boolean(result) && landed >= (result?.drops.length ?? 0) && !animating;
  const shownWin = settled ? (result?.payout_chips ?? 0) : droppedChips;
  const showPaidReceipt = Boolean(
    result &&
    completionId === result.id &&
    (!incremental || incremental.complete) &&
    !animating &&
    !uncertain &&
    !busy
  );
  const toppedUp = Boolean(
    result && settled && Math.round(result.payout_chips * 100) > Math.round(droppedChips * 100)
  );
  const setup = !animating && (
    <BonusSetup
      budget={budget}
      entryReady={earned.ready}
      awardLoading={earned.loading}
      awardError={earned.error}
      onChange={setBudget}
      diamonds={state?.player?.spendable ?? null}
      disabled={busy || uncertain || restartOwed}
      game="plinko"
      guarantee={earned.quote}
      clubId={clubId ?? ''}
      leave={(to) => {
        if (busyRef.current) return;
        releaseGuard();
        navigate(to);
      }}
      held={holding}
      dropsDocked
    />
  );
  return (
    <div className={`${styles.page} ${styles.fullscreenPage} ${plinkoStyles.cabinet}`}>
      {/* No exit is printed while a game is owed or in flight. */}
      {!holding && (
        <button className={styles.back} onClick={() => navigate(`/clubs/${clubId}/diamond-games`)}>
          ‹ Diamond Spins
        </button>
      )}
      {!holding && <DiamondSpinsTabs clubId={clubId ?? ''} />}
      <GameConsole
        game="plinko"
        railLayout
        collapseSetup
        setup={setup}
        // The drop value is the one choice Drop Diamonds cannot be pressed
        // without (R6), so it rides in the pinned bar beside that plate: the
        // choice and the press are both on the opening screen (2026-10-12).
        dock={
          earned.ready && (
            <PlinkoDropSelector
              budget={budget}
              onChange={setBudget}
              disabled={busy || uncertain || restartOwed || animating}
              docked
              sculpted
            />
          )
        }
        titleArtwork={`${import.meta.env.BASE_URL}assets/diamond-spins/${isSuper ? 'super-plinko' : 'plinko'}-cabinet-badge.webp`}
        title={diamondGameTitle('plinko', boost)}
        help={
          <PageHelp
            title={diamondGameTitle('plinko', boost)}
            summary="Choose A Drop Value, Then Drop One Or Drop All. Each Released Drop Credits Your Chip Balance."
            steps={[
              {
                title: 'Diamonds Per Drop',
                body: `Choose The Value Of Each Drop. Your Entry Can Make Up To ${PLINKO_MAX_DROPS} Drops. Larger Drops Reach The Same Slots With More Diamonds At Stake.`,
                target: '[data-plinko-selector]',
              },
              {
                title: 'Payouts',
                body: `Outer Slots Pay More Than Middle Slots.${table ? ' The Top Slot Pays ' + multiplierLabel(table.max_multiplier_cents) + '.' : ''}${guaranteedChips === null ? '' : ' This Round Pays At Least ' + gameChips(guaranteedChips) + ' Chips.'}`,
                target: '[data-scene="plinko"]',
              },
              {
                title: 'Release Your Drops',
                body: 'Drop One Releases One Diamond Drop. Drop All Releases The Remaining Drops. Each Released Prize Credits Your Club Balance.',
                target: '[data-game-actions]',
              },
            ]}
          >
            {incremental && incremental.released_count > 0 && (
              <dl>
                <dt>Last Drop</dt>
                <dd>{gameChips(incremental.drops[incremental.released_count - 1].payout_chips)}</dd>
              </dl>
            )}
            <GamePanel
              title="Bonus Proof"
              pill={verified === true ? 'Verified' : 'Sealed'}
              foot="foot"
            >
              <p className={`sc-copy ${styles.proofHash}`}>
                {ticket?.hash ?? result?.server_seed_hash ?? 'Preparing Your Ticket'}
              </p>
              <label className={styles.seedField}>
                Your Seed
                <input
                  className={styles.seedInput}
                  value={seed}
                  maxLength={64}
                  disabled={busy || animating || uncertain}
                  onChange={(e) => setSeed(e.target.value)}
                  onBlur={(e) => {
                    if (!e.target.value.trim()) setSeed(randomClientSeed());
                  }}
                />
              </label>
              {result && !animating && (
                <p className={`sc-copy ${styles.proofHash}`}>
                  Completed Bonus: {result.server_seed_hash}
                </p>
              )}
              {result && !animating && (
                <button className={styles.back} disabled={busy} onClick={() => void verify()}>
                  Verify Every Drop
                </button>
              )}
              {verified !== null && (
                <p className="sc-copy">
                  {verified
                    ? 'Every Drop And Chip Prize Matches The Sealed Bonus.'
                    : 'The Bonus Could Not Be Verified.'}
                </p>
              )}
            </GamePanel>
            {result && !animating && (
              <GamePanel title="Your Results" pill={`${result.drops.length} Drops`} foot="foot">
                {result.multipliers_cents.map((mult, slot) => {
                  const balls = result.drops.filter((b) => b.slot === slot);
                  return balls.length ? (
                    <div className={styles.row} key={slot}>
                      <span className="sc-label">
                        {balls.length} At {multiplierLabel(mult)}
                      </span>
                      <span>
                        {gameChips(balls.reduce((sum, b) => sum + b.payout_chips, 0))} Chips
                      </span>
                    </div>
                  ) : null;
                })}
                {toppedUp && (
                  <div className={`${styles.row} ${plinkoStyles.guaranteeRow}`}>
                    <span className="sc-label">Final Chip Credit</span>
                    <span>{gameChips(result.payout_chips)} Chips Booked</span>
                  </div>
                )}
              </GamePanel>
            )}
          </PageHelp>
        }
        pill={
          saved
            ? 'Resuming'
            : uncertain
              ? 'Settling'
              : animating
                ? 'Dropping'
                : completionId
                  ? 'Completed'
                  : heal.resuming
                    ? 'Resuming'
                    : undefined
        }
        bays={[
          { label: 'Entry', value: total.toLocaleString() },
          {
            label: 'Per Drop',
            value: animating
              ? (result?.diamonds_per_drop ?? 0).toLocaleString()
              : budget.denomination === null
                ? 'Choose'
                : budget.denomination.toLocaleString(),
          },
          {
            label: 'Drops',
            value:
              animating && result
                ? `${landed}/${totalDrops}`
                : chosenDrops === null
                  ? 'Choose'
                  : chosenDrops.toLocaleString(),
          },
          {
            label: showPaidReceipt ? 'Paid' : 'Chip Prize',
            value:
              showPaidReceipt && result
                ? `${gameChips(result.payout_chips)} Chips`
                : gameChips(incremental?.released_chips ?? shownWin),
          },
        ]}
        secondary={{
          label: 'Drop All',
          onClick: () => {
            triggerHaptic('medium');
            if (animating) void release(true);
            else void play(undefined, true);
          },
          disabled: busy || uncertain || (animating ? allReleased : blocked || !ticket),
        }}
        primary={{
          label: 'Drop One',
          onClick: () => {
            triggerHaptic('light');
            if (animating) void release(false);
            else void play();
          },
          disabled: busy || uncertain || (animating ? allReleased : blocked || !ticket),
        }}
      >
        {standing && <GameStanding {...standing} />}
        <div ref={stageRef} className={styles.sceneFit} data-scene="plinko">
          <PlinkoBoard
            compactLegend
            title={diamondGameTitle('plinko', boost)}
            width={Math.max(240, Math.min(680, width))}
            multipliersCents={painted}
            path={null}
            dropKey={burstCounts ? receiptKey + 0x100000000 : receiptKey}
            batchPathBits={animating ? paths : null}
            batchLandedTotals={burstCounts ?? undefined}
            batchStart={burstCounts ? burst?.from : undefined}
            onProgress={(count) =>
              setLanded(
                burstCounts
                  ? (burstCounts[count - 1] ?? burst?.from ?? alreadyLanded)
                  : alreadyLanded + count
              )
            }
            onLanded={landedAll}
            restingSlot={
              result?.table_version === table?.version
                ? (result?.drops[Math.max(0, landed - 1)]?.slot ?? null)
                : null
            }
          />
        </div>
        <p className="sc-copy" role="status">
          {error ??
            (animating && !allReleased
              ? `${totalDrops - released} ${totalDrops - released === 1 ? 'Drop' : 'Drops'} In Hand`
              : settled && result
                ? `${gameChips(result.payout_chips)} Chips Booked From ${totalDrops} Drops`
                : '')}
        </p>
        {!animating && blocked && state && (
          <p className="sc-copy">
            {!earned.ready
              ? (earned.error ??
                (earned.loading
                  ? 'Checking Your Wheel Award'
                  : 'Win Plinko On Diamond Spins To Play.'))
              : state.frozen
                ? 'Games Are Paused For Maintenance. Play Resumes By Itself After The Break.'
                : !state.available
                  ? 'Plinko Is Not Open Here Yet.'
                  : !state.player?.is_member
                    ? 'Join The Club To Play.'
                    : state.player.spendable < bonusWalletDebit(budget)
                      ? budget.award
                        ? 'Buy More Diamonds To Play.'
                        : 'Buy More Diamonds Or Change Your Entry.'
                      : !validPlinkoBudget(budget)
                        ? ''
                        : !table
                          ? 'The Plinko Table Is Not Open For This Entry.'
                          : waitSeconds > 0
                            ? `Your Next Drop Is Ready In ${waitSeconds} Seconds.`
                            : 'Checking Your Entry'}
          </p>
        )}
      </GameConsole>
      {result && showPaidReceipt && (
        <BonusCompletion
          key={result.id}
          clubId={clubId ?? ''}
          clubUuid={uuid}
          awardId={result.award_id ?? null}
          chips={result.payout_chips}
          prizeSplit={result.prize_split}
          stakeChips={
            result.diamonds_per_chip > 0 ? result.bet_diamonds / result.diamonds_per_chip : null
          }
          playOut={result.payout_version === 5}
          detail={
            incremental?.guarantee_top_up_chips
              ? `${result.drops.length} Drops Completed. Guarantee Added ${gameChips(incremental.guarantee_top_up_chips)} Chips.`
              : `${result.drops.length} Drops Completed.`
          }
          // The best bucket the batch landed in, lit in its own tint.
          game="plinko"
          figure={
            result.drops.length
              ? Math.max(...result.drops.map((drop) => drop.multiplier_cents)) / 100
              : null
          }
        />
      )}
    </div>
  );
}
