import { choiceLossGuarantee, roadSurvivesV5 } from '../utils/choiceProgressiveGuarantee';
import GameStanding from '../components/games/GameStanding';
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
import PageHelp from '../components/help/PageHelp';
import { useLiveBonusGuard } from '../hooks/useLiveBonusGuard';
import {
  pendingBonus,
  clearPendingBonus,
  PriorBonusPending,
} from '../services/diamondBonusRecovery';
import { useBonusBudget } from '../hooks/useBonusBudget';
import { useEarnedBonus } from '../hooks/useEarnedBonus';
import DiamondSpinsTabs from '../components/games/DiamondSpinsTabs';
import BonusCompletion from '../components/games/BonusCompletion';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useAuthUser } from '../hooks/useAuthUser';
import { bonusPrizeBay, GameConsole, GamePanel } from '../components/games/GameConsole';
import BonusSetup, { guaranteeCopy } from '../components/games/BonusSetup';
import SealedPrize from '../components/games/SealedPrize';
import SealedGame, { type SealedEntry } from '../components/games/SealedGame';
import { useSealedEntry } from '../hooks/useSealedEntry';
import { useGameCooldown } from '../hooks/useGameCooldown';
import { useAutoSettle, useStandingRefresh } from '../hooks/useAutoSettle';
import { useRefusedAward } from '../hooks/useRefusedAward';
import {
  bonusTotal,
  bonusWalletDebit,
  earnedReceiptBudget,
  gameChips,
  validBonusBudget,
} from '../utils/bonusGameBudget';
import {
  DiamondBonusService,
  BonusRefusal,
  BonusUnreadable,
  type BonusStart,
} from '../services/DiamondBonusService';
import ChoiceScene from '../components/games/ChoiceScene';
import {
  ChoiceMoveRefused,
  DiamondChoiceService,
  parseChoiceRound,
  type ChoiceRound,
  type ChoiceState,
} from '../services/DiamondChoiceService';
import { supabase } from '../lib/supabase';
import {
  ROAD_COIN_REFERENCE_CENTS,
  isRoadCoinVersion,
  roadCoinLadderCents,
} from '../utils/roadCoin';
import {
  CHOICE_MODE,
  CHOICE_PAYOUT_VERSION,
  roadLadder,
  roadRoundLadder,
  roadSurvives,
  choiceRoundVerified,
  verifyChoiceRoundDetailed,
  type ChoiceGame,
  type ChoiceVerdict,
} from '../utils/diamondChoiceMath';
import { diamondBonusFloor } from '../utils/diamondBonusPayout';
import { diamondGameTitle } from '../utils/diamondGameTitles';
import { randomClientSeed } from '../utils/wheelFairness';
import { compactChips } from '../utils/format';
import { resolveClubUUID } from '../utils/clubIdResolver';
import { reportError } from '../utils/errorReporter';
import { triggerHaptic } from '../services/HapticService';
import '../components/console/SpadeConsole.css';
import styles from './diamondGames.module.css';
// The real game pages install the scene-health writer; the test page never does.
import { installDiamondSceneRecorder } from '../services/DiamondSceneRecorder';

installDiamondSceneRecorder();

interface Ticket {
  id: string;
  hash: string;
}
/** "1.10x" and "20.00x": the road's multipliers always read with two decimals. */
const multiplierCopy = (cents: number) => `${(cents / 100).toFixed(2)}x`;
/** The fixed road of contracts 4 and 5, for a quote that does not name the
 * coin contract. A round already on the board paints its own, from its receipt;
 * a contract-6 quote paints the ladder its own floor was dealt. */
const ROAD = roadLadder(CHOICE_MODE.crossing, CHOICE_PAYOUT_VERSION) as readonly number[];
/** "1 Safe · 2 Safe · 3 Hit": a contract-6 road's sealed coins, in the order flipped. */
const coinCopy = (coins: readonly boolean[]) =>
  coins.map((safe, i) => `${i + 1} ${safe ? 'Safe' : 'Hit'}`).join(' · ');
/** What the page says while it mends something by itself. None of these asks
 * the player to do anything, so none of them reads as an error. */
const RECONNECTING = 'Reconnecting To Your Game';
const PREPARING_TICKET = 'Preparing Your Ticket';
const CALM = new Set([
  RECONNECTING,
  PREPARING_TICKET,
  'Settling Your Round',
  'Settling Your Previous Round First',
  'Confirming Your Move',
  PLAY_TO_CONTINUE,
]);
/** What the rules say about the one setting, from the same constants the server mirrors. */
const ONE_SETTING = {
  crossing: (road: readonly number[]) =>
    `${road.length} Streets Pay ${multiplierCopy(road[0])} Up To ${multiplierCopy(road[road.length - 1])}.`,
  mines: `${CHOICE_MODE.mines} Mines Hide Among 25 Tiles.`,
} as const;
export default function DiamondChoicePage({ game }: { game: ChoiceGame }) {
  const { user } = useAuthUser();
  const { clubId } = useParams();
  const { search } = useLocation();
  const scope = `${user?.id ?? ''}:${clubId ?? ''}:${game}`;
  // A game won under wheel contract 7 is drawn and paid when it starts and plays
  // itself out on its own page; every earlier game is played below, unchanged.
  const visit = `${scope}:${new URLSearchParams(search).get('wheelAward') ?? ''}`;
  const [sealed, setSealed] = useState<{ visit: string; uuid: string; entry: SealedEntry } | null>(
    null
  );
  if (clubId && sealed?.visit === visit)
    return (
      <SealedGame
        key={visit}
        clubId={clubId}
        clubUuid={sealed.uuid}
        game={game}
        entry={sealed.entry}
      />
    );
  return (
    <DiamondChoiceGame
      key={scope}
      game={game}
      onSealed={(uuid, entry) => setSealed({ visit, uuid, entry })}
    />
  );
}
function DiamondChoiceGame({
  game,
  onSealed,
}: {
  game: ChoiceGame;
  onSealed: (uuid: string, entry: SealedEntry) => void;
}) {
  const { clubId } = useParams();
  const { user } = useAuthUser();
  const navigate = useNavigate();
  const { search } = useLocation();
  // The award the wheel sent the player here to play, when it did.
  const linkedAward = new URLSearchParams(search).get('wheelAward');
  const [uuid, setUuid] = useState<string | null>(null);
  const [legacyState, setState] = useState<ChoiceState | null>(null);
  const [quotedEntry, setQuotedEntry] = useState<string | null>(null);
  const [round, setRound] = useState<ChoiceRound | null>(null);
  // The round the console is still PRINTING while the scene plays the street
  // out. The confirmed answer lands in `round` the moment the server speaks;
  // the pill, the bays, the readout and the plate labels keep showing the
  // round the player can still see until the scene says the donkey got there.
  const [printed, setPrinted] = useState<ChoiceRound | null>(null);
  const [completionId, setCompletionId] = useState<string | null>(null);
  const [revealedId, setRevealedId] = useState<string | null>(null);
  // The one setting. Nobody picks a difficulty; the payout carries it, and the
  // server refuses any other mode for a new round. A saved open round keeps its own.
  const mode = CHOICE_MODE[game];
  const [selectedBudget, setBudget] = useBonusBudget(clubId, game);
  const earned = useEarnedBonus(uuid, game, selectedBudget, mode);
  useSealedEntry(uuid, earned, round, onSealed);
  const budget = earned.budget;
  // Only the player's own tap on Start Round begins play (Dan 2026-09-21, R9).
  // Double Diamonds is retired (Dan 2026-10-16), so there is no offer step.
  const state = (earned.gameState as ChoiceState | null) ?? legacyState;
  const bet = bonusTotal(budget);
  const [seed, setSeed] = useState(randomClientSeed);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingMine, setPendingMine] = useState<number | null>(null);
  const [sceneBusy, setSceneBusy] = useState(false);
  // The player has committed to the next street and the server has not
  // answered. Only a crossing pick: a start, a settle and an uncertain round
  // are all `busy`, and none of them is the donkey stepping to the kerb.
  const [moving, setMoving] = useState(false);
  // The move the player has committed to, named on the plate they pressed and
  // in the pill, until the result is theirs to see. A crossing pick belongs to
  // the scene from here: it clears when the donkey lands, so the plate does not
  // go back to naming a street the player has not been shown yet.
  const [pendingAction, setPendingAction] = useState<'cross' | 'reveal' | 'book' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A wager whose answer never arrived, or a move whose confirmed result the
  // page has not read yet. The page settles it on its own schedule
  // (useAutoSettle); the player is never asked to check anything.
  const [uncertain, setUncertain] = useState(false);
  const [settleAttempts, setSettleAttempts] = useState(0);
  // The server answered the saved wager BONUS_SENDS_PER_REQUEST times and this
  // browser could verify none of the answers. It stays saved (money may have
  // moved) and nothing more is sent for it from this document. The page mends
  // it by itself (owner ruling 2026-12-22): it refreshes once, which brings a
  // newer build and replays the saved wager against its own ticket, and after
  // that it reads the game until the server's own round answers.
  const [saved, setSaved] = useState(false);
  // The server refused a ticket that could no longer open a round and charged
  // nothing, so the same wager goes again on a fresh ticket - once per press.
  const [restartOwed, setRestartOwed] = useState(false);
  // A game read or a ticket deal that failed is tried again by the page
  // itself, on the same schedule as a saved wager. Nobody is told to refresh.
  const [loadFailures, setLoadFailures] = useState(0);
  const [loadTry, setLoadTry] = useState(0);
  const [ticketFailures, setTicketFailures] = useState(0);
  const [ticketTry, setTicketTry] = useState(0);
  const [verified, setVerified] = useState<ChoiceVerdict | null>(null);
  // What this browser made of the sealed round it has just been shown. The
  // page runs the check itself, once, in the background: proving a round used
  // to mean opening a collapsed panel and pressing a button inside the five
  // seconds before the receipt left for the wheel.
  const [autoVerdict, setAutoVerdict] = useState<{ id: string; verdict: ChoiceVerdict } | null>(
    null
  );
  const autoVerified = useRef<string | null>(null);
  const [waitSeconds, setWaitSeconds] = useGameCooldown();
  const mounted = useRef(true),
    busyRef = useRef(false),
    generation = useRef(0);
  const currentRound = useRef(round);
  currentRound.current = round;
  const uncertainTicket = useRef<string | null>(null);
  const heldStart = useRef<BonusStart | null>(null);
  const mineIntentKey = `mine-first-tile:${user?.id}:${uuid}`;
  // The exact wager the server refused for its ticket alone. It goes again,
  // unchanged but for the fresh ticket: never rebuilt from what the page
  // happens to show by then (another award, another Double Down answer).
  const owed = useRef<BonusStart | null>(null);
  // The reason the server gave for the last move it refused, while it is on screen.
  const refusedMove = useRef<string | null>(null);
  const upgraded = round
    ? earnedReceiptBudget(round as unknown as Record<string, unknown>)?.award?.boostMultiplier === 2
    : budget.award?.boostMultiplier === 2;
  const title = diamondGameTitle(game, upgraded ? 2 : 1);

  const load = useCallback(
    async (id: string) => {
      const g = ++generation.current;
      setQuotedEntry(null);
      const next = await DiamondChoiceService.state(id, game, mode, Math.min(bet, 5000));
      if (!mounted.current || generation.current !== g) return;
      setState(next);
      setQuotedEntry(`${id}:${game}:${mode}:${bet}`);
      setWaitSeconds(next.seconds_until_next);
      if (next.open_round) {
        setRound((current) => {
          const incoming = next.open_round!;
          // A quote/history read can finish after a confirmed tile. Round
          // progress is monotonic, even when consuming an award changes entry.
          if (
            current?.id === incoming.id &&
            (current.status !== 'open' || current.picked.length > incoming.picked.length)
          )
            return current;
          return incoming;
        });
        setCompletionId(next.open_round.id);
        setBudget((current) =>
          bonusTotal(current) === next.open_round!.bet_diamonds
            ? current
            : (earnedReceiptBudget(next.open_round! as unknown as Record<string, unknown>) ?? {
                base:
                  next.open_round!.bet_diamonds > 2500
                    ? next.open_round!.bet_diamonds / 2
                    : next.open_round!.bet_diamonds,
                doubled: next.open_round!.bet_diamonds > 2500,
                denomination: null,
              })
        );
        setTicket(null);
        if (!heldStart.current) {
          setUncertain(false);
          uncertainTicket.current = null;
        }
      } else {
        const current = currentRound.current;
        const finished = next.history.find(
          (r) => r.id === current?.id || r.commit_id === uncertainTicket.current
        );
        if (finished) setRound(finished);
        if (!heldStart.current) {
          setUncertain(false);
          uncertainTicket.current = null;
        }
      }
      return next;
    },
    [game, mode, bet, setBudget, setWaitSeconds]
  );

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    (async () => {
      if (!clubId) return;
      try {
        const id = await resolveClubUUID(clubId);
        if (cancelled) return;
        setUuid(id);
        const pending = pendingBonus(user?.id ?? '', id, game);
        if (pending) {
          // Replayed by useAutoSettle as soon as the game state is in.
          heldStart.current = pending;
          uncertainTicket.current = pending.commitId;
          setBudget(pending.budget);
          setSeed(pending.seed);
          setUncertain(true);
        }
        await load(id);
        if (!cancelled) {
          setLoadFailures(0);
          setError((current) => (current === RECONNECTING ? null : current));
        }
      } catch (e) {
        reportError(e, 'DiamondChoicePage.load');
        if (!cancelled) {
          setError(RECONNECTING);
          setLoadFailures((count) => count + 1);
        }
      }
    })();
    return () => {
      cancelled = true;
      mounted.current = false;
      generation.current++;
    };
  }, [clubId, user?.id, load, game, setBudget, loadTry]);
  useAutoSettle(loadFailures > 0, loadFailures, async () => {
    setLoadTry((count) => count + 1);
    return true;
  });

  const newTicket = useCallback(async () => {
    const { data, error: rpcError } = await supabase.rpc('fn_diamond_game_commit', {
      p_game: game,
    });
    if (rpcError) throw rpcError;
    const value = data as unknown as {
      ok: boolean;
      commit_id: string;
      server_seed_hash: string;
      error?: string;
    };
    if (
      value?.ok !== true ||
      typeof value.commit_id !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value.commit_id) ||
      typeof value.server_seed_hash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.server_seed_hash)
    )
      throw new Error(value?.error ?? 'The Game Ticket Could Not Be Loaded');
    const next = { id: value.commit_id, hash: value.server_seed_hash };
    if (mounted.current) {
      setTicket(next);
      // A fresh player seed for every ticket, chosen after its hash is on
      // screen, so no dealt seed can have been picked knowing the player's
      // (fairness audit 2026-09-21). An owed wager keeps its own seed.
      if (!owed.current) setSeed(randomClientSeed());
    }
    return next;
  }, [game]);

  // A commitment is obtained and displayed before the player starts the wager.
  useEffect(() => {
    if (!state?.available || round?.status === 'open' || ticket || uncertain) return;
    let cancelled = false;
    newTicket()
      .then(() => {
        if (cancelled) return;
        setTicketFailures(0);
        setError((current) => (current === PREPARING_TICKET ? null : current));
      })
      .catch((e) => {
        reportError(e, 'DiamondChoicePage.ticket');
        if (cancelled) return;
        setError(PREPARING_TICKET);
        setTicketFailures((count) => count + 1);
      });
    return () => {
      cancelled = true;
    };
  }, [state?.available, round?.status, ticket, uncertain, newTicket, ticketTry]);
  useAutoSettle(ticketFailures > 0 && !ticket && !uncertain, ticketFailures, async () => {
    setTicketTry((count) => count + 1);
    return true;
  });

  /** Stop sending a saved wager whose answers will not verify and read the
   * game again: the read shows any round the wager opened. The page then mends
   * it by itself: see `saved` above. */
  const keepForNextVisit = (id: string) => {
    setPendingMine(null);
    setSaved(true);
    setError(null);
    void earned.refresh();
    void load(id).catch((readError) => reportError(readError, 'DiamondChoicePage.saved'));
  };
  const refreshAfterOpen = (id: string) => {
    // The verified start already owns this round. A delayed or unavailable
    // history read must never turn that success into an uncertain wager.
    void load(id).catch((error) => {
      reportError(error, 'DiamondChoicePage.refreshAfterOpen');
      if (mounted.current) setLoadFailures((count) => count + 1);
    });
  };
  const refresh = async (): Promise<boolean> => {
    if (!uuid || busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    try {
      if (heldStart.current) {
        const recovered = parseChoiceRound(
          await DiamondBonusService.start(heldStart.current, user?.id ?? '')
        );
        if (!mounted.current) return true;
        earned.consume(recovered.award_id);
        currentRound.current = recovered;
        setRound(recovered);
        setCompletionId(recovered.id);
        heldStart.current = null;
        uncertainTicket.current = null;
        setUncertain(false);
        setTicket(null);
        if (game === 'mines') {
          setError(null);
          setSettleAttempts(0);
          refreshAfterOpen(uuid);
          return true;
        }
      }
      await earned.refresh();
      await load(uuid);
      if (mounted.current) {
        setError(null);
        setSettleAttempts(0);
      }
    } catch (e) {
      reportError(e, 'DiamondChoicePage.refresh');
      if (mounted.current) {
        if (e instanceof BonusRefusal) {
          const refused = heldStart.current;
          heldStart.current = null;
          uncertainTicket.current = null;
          setUncertain(false);
          setSettleAttempts(0);
          setTicket(null);
          setError(e.message);
          settleRefusal(e, refused);
        } else if (e instanceof BonusUnreadable && e.final) {
          keepForNextVisit(uuid);
        } else {
          // Not an answer: the page tries again on its own schedule.
          setSettleAttempts((count) => count + 1);
          setError('Settling Your Round');
        }
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
    return true;
  };
  useAutoSettle(uncertain && !saved, settleAttempts, refresh);
  // What the server's own state says about starting now. Deliberately without
  // the entry quote, which blinks off during every start and must not count as
  // the server changing its mind.
  const stateBlocked =
    !earned.ready ||
    !validBonusBudget(budget) ||
    !state?.available ||
    state.frozen ||
    !state.is_member ||
    state.max_steps < 1 ||
    (!earned.award && state.rounds_today >= state.daily_limit) ||
    waitSeconds > 0 ||
    state.diamonds < bonusWalletDebit(budget);
  // An earned award has its own validated quote for this exact game, setting and stake.
  // The separately fetched standalone quote is only required for a wallet-funded entry.
  const hasEntryQuote =
    (game === 'mines' && !!earned.gameState) || quotedEntry === `${uuid}:${game}:${mode}:${bet}`;
  const blocked = stateBlocked || !hasEntryQuote;
  const refusal = useRefusedAward(earned.award?.id, stateBlocked);
  /** One place decides what a refusal means; the start and the replay both land here. */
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
    if (game === 'mines') {
      setPendingMine(null);
      if (sessionStorage.getItem(mineIntentKey)?.startsWith(`${refused?.commitId}:`))
        sessionStorage.removeItem(mineIntentKey);
    }
    refusal.refuse(refused?.budget.award?.id);
    void earned.refresh();
  };
  /** Starts the round the page shows, or - given `resend` - re-sends exactly the
   * wager the server refused for its ticket, on the ticket now in hand. */
  const start = async (resend?: BonusStart) => {
    if (
      !uuid ||
      !ticket ||
      !state ||
      busyRef.current ||
      uncertain ||
      round?.status === 'open' ||
      (!resend && blocked)
    )
      return;
    busyRef.current = true;
    generation.current++;
    setQuotedEntry(null);
    setBusy(true);
    setError(null);
    setVerified(null);
    // An emptied "Your Seed" is not a decision the player made about this
    // round: the service refuses a blank seed before anything is sent, and
    // that refusal reads to the page exactly like the server's own. The page
    // deals itself a seed instead, and shows the one the round was sent with,
    // so Round Proof still names what was actually used. A resend keeps its
    // own seed, because it is the same wager going again.
    const sent = seed.trim() ? seed : randomClientSeed();
    if (sent !== seed) setSeed(sent);
    const request: BonusStart = resend
      ? { ...resend, commitId: ticket.id, serverSeedHash: ticket.hash }
      : {
          clubId: uuid,
          game,
          mode,
          budget,
          commitId: ticket.id,
          serverSeedHash: ticket.hash,
          seed: sent,
          maxSteps: state.max_steps,
        };
    if (resend && game === 'mines') {
      const original = sessionStorage.getItem(mineIntentKey);
      const [commit, cell] = original?.split(':') ?? [];
      if (commit === resend.commitId)
        sessionStorage.setItem(mineIntentKey, `${request.commitId}:${cell}`);
    }
    uncertainTicket.current = request.commitId;
    heldStart.current = request;
    try {
      const next = parseChoiceRound(await DiamondBonusService.start(request, user?.id ?? ''));
      if (!mounted.current) return;
      earned.consume(next.award_id);
      currentRound.current = next;
      setRound(next);
      setCompletionId(next.id);
      heldStart.current = null;
      setTicket(null);
      uncertainTicket.current = null;
      setUncertain(false);
      refreshAfterOpen(uuid);
      return next;
    } catch (e) {
      reportError(e, 'DiamondChoicePage.start');
      if (mounted.current) {
        if (e instanceof PriorBonusPending) {
          // Another tab's wager is still saved: it settles first, by itself.
          heldStart.current = e.prior;
          uncertainTicket.current = e.prior.commitId;
          setBudget(e.prior.budget);
          setUncertain(true);
          setSettleAttempts(0);
          setError('Settling Your Previous Round First');
        } else if (e instanceof BonusRefusal) {
          // Nothing was charged. The ticket is spent either way, so a fresh
          // one is dealt; when the ticket itself was the refusal the same
          // wager is sent again on it.
          const refused = heldStart.current;
          heldStart.current = null;
          uncertainTicket.current = null;
          setUncertain(false);
          setTicket(null);
          setError(e.message);
          settleRefusal(e, refused);
          // This start cleared the entry quote. Read it again, so the next
          // start is not held on "Checking Your Entry" until someone refreshes.
          void load(uuid).catch((requoteError) => {
            reportError(requoteError, 'DiamondChoicePage.requote');
            if (mounted.current) setLoadFailures((count) => count + 1);
          });
        } else if (e instanceof BonusUnreadable && e.final) {
          setUncertain(true);
          keepForNextVisit(uuid);
        } else {
          // The answer never arrived. The saved wager is replayed by
          // useAutoSettle until the server says what happened.
          setUncertain(true);
          setSettleAttempts(0);
          setError('Settling Your Round');
        }
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const act = async (
    action: 'pick' | 'cashout',
    cell: number | null,
    round = currentRound.current
  ) => {
    if (!uuid || !round || round.status !== 'open' || busyRef.current || uncertain || sceneBusy)
      return;
    const firstTile =
      game === 'mines' &&
      action === 'pick' &&
      round.picked.length === 0 &&
      sessionStorage.getItem(mineIntentKey) === `${round.commit_id}:${cell}`;
    const settleTile = () => {
      if (firstTile) sessionStorage.removeItem(mineIntentKey);
      if (game === 'mines') setPendingMine(null);
    };
    const stepping = game === 'crossing' && action === 'pick';
    let handedToScene = false;
    busyRef.current = true;
    setPendingAction(action === 'cashout' ? 'book' : game === 'crossing' ? 'cross' : 'reveal');
    // A stale read in flight must not rewind the donkey; the entry quote is
    // left alone, because a move never changes what a new round would cost.
    generation.current++;
    setBusy(true);
    if (stepping) setMoving(true);
    setError(null);
    setVerified(null);
    refusedMove.current = null;
    try {
      const next = await DiamondChoiceService.act(round, action, cell);
      if (!mounted.current) return;
      settleTile();
      currentRound.current = next;
      if (
        game === 'crossing' &&
        action === 'pick' &&
        (next.status !== round.status || next.picked.length !== round.picked.length)
      ) {
        setPrinted(round);
        setSceneBusy(true);
        handedToScene = true;
      }
      setRound(next);
      // No buzz here for either game (2026-09-26). The crossing's would give
      // the result away before the car reaches the donkey, and Mines now turns
      // its tile over with its own chime or blast and its own buzz, on the
      // render that shows it (MinesGrid). One event, one buzz.
      // THE ANSWER IS THE ROUND. fn_choice_act returns the whole round, and an
      // open street needs nothing else: the budget, the ticket, the completion
      // id and the entry quote the page holds are the ones this move was made
      // on. Only a round that has ENDED reads the game again - for today's
      // count, the cooldown and the receipt list - and that read is background
      // work on the retry path start() already uses, never this move's
      // confirmation. Losing it used to withhold the receipt and hold the
      // player on an unconfirmed money move that the server had in fact
      // answered.
      if (next.status !== 'open')
        void load(uuid).catch((readError) => {
          reportError(readError, 'DiamondChoicePage.afterMove');
          if (mounted.current) setLoadFailures((count) => count + 1);
        });
    } catch (e) {
      // Only the move itself can land here now. Money may have moved, so
      // nothing is printed: the confirmed result is read back by useAutoSettle.
      reportError(e, 'DiamondChoicePage.act');
      if (mounted.current) {
        if (e instanceof ChoiceMoveRefused) {
          settleTile();
          // The server answered, and nothing on the round moved: its reason is
          // shown as it is. The game is read again, so a break shows and the
          // page's own break reads run; they take the reason down when play
          // resumes (below). There is nothing to confirm.
          refusedMove.current = e.message;
          setError(e.message);
          void load(uuid).catch((readError) => {
            reportError(readError, 'DiamondChoicePage.moveRefused');
            if (mounted.current) setLoadFailures((count) => count + 1);
          });
        } else {
          // The answer never arrived: the confirmed result is read back by
          // useAutoSettle.
          setUncertain(true);
          setSettleAttempts(0);
          setError('Confirming Your Move');
        }
      }
    } finally {
      busyRef.current = false;
      if (mounted.current) {
        setBusy(false);
        if (stepping) setMoving(false);
        if (!handedToScene) setPendingAction(null);
      }
    }
  };
  // EVERY FINISHED ROUND CHECKS ITSELF. Nothing blocks on this and nobody is
  // asked to press anything; a round that does not verify is reported, and the
  // sentence the player is already reading says so.
  useEffect(() => {
    if (!round || round.status === 'open' || !round.proof || autoVerified.current === round.id)
      return;
    const id = round.id;
    autoVerified.current = id;
    void verifyChoiceRoundDetailed(round)
      .then((verdict) => {
        if (!mounted.current) return;
        setAutoVerdict({ id, verdict });
        if (!choiceRoundVerified(verdict))
          reportError(
            new Error(`autoVerify ${JSON.stringify(verdict)}`),
            'DiamondChoicePage.autoVerify'
          );
      })
      .catch((e) => reportError(e, 'DiamondChoicePage.autoVerify'));
  }, [round]);
  // A wager the server refused for its ticket alone is sent again on the
  // fresh ticket, once, without the player pressing Start twice.
  const firstMove = useRef(act);
  firstMove.current = act;
  useEffect(() => {
    if (game !== 'mines' || busy || busyRef.current || uncertain || !round) return;
    const stored = sessionStorage.getItem(mineIntentKey);
    if (!stored) return;
    const [commit, rawCell] = stored.split(':');
    if (round.commit_id !== commit) return;
    const cell = Number(rawCell);
    if (
      round.status !== 'open' ||
      round.picked.length > 0 ||
      !Number.isInteger(cell) ||
      cell < 0 ||
      cell >= 25
    ) {
      sessionStorage.removeItem(mineIntentKey);
      setPendingMine(null);
      return;
    }
    setPendingMine(cell);
    void firstMove.current('pick', cell, round);
  }, [game, busy, uncertain, round, mineIntentKey]);

  const startRef = useRef(start);
  startRef.current = start;
  const restarts = useRef(0);
  const refuseAward = refusal.refuse;
  useEffect(() => {
    // The owed wager is re-sent as it was; only the server decides whether it
    // can still start (a refusal now settles like any other).
    if (!restartOwed || !ticket || uncertain || busy || round?.status === 'open') return;
    setRestartOwed(false);
    const wager = owed.current;
    owed.current = null;
    if (!wager) return;
    if (restarts.current >= 2) {
      // Fresh tickets keep being refused. The wager is not sent again, and its
      // award is let go like any other refusal: the page says why and never
      // holds the player on a game that will not start by itself.
      if (game === 'mines') {
        setPendingMine(null);
        if (sessionStorage.getItem(mineIntentKey)?.startsWith(`${wager.commitId}:`))
          sessionStorage.removeItem(mineIntentKey);
      }
      refuseAward(wager.budget.award?.id);
      return;
    }
    restarts.current += 1;
    void startRef.current(wager);
  }, [restartOwed, ticket, uncertain, busy, round?.status, refuseAward, game, mineIntentKey]);
  // THE GAME THIS PAGE OWES CANNOT START RIGHT NOW, by the server's own state.
  // The page says so plainly, lets go of the player, and reads again by itself
  // until it can (owner ruling 2026-12-22).
  const gameName = diamondGameTitle(game);
  const cannotReason =
    !earned.award || round || !state
      ? null
      : state.frozen
        ? 'Paused For The Maintenance Break'
        : !state.available
          ? `${gameName} Is Not Open Right Now`
          : !state.is_member
            ? 'Join The Club To Play'
            : state.diamonds < bonusWalletDebit(budget)
              ? 'Waiting On Diamonds'
              : state.max_steps < 1
                ? `${gameName} Is Waiting On Its Prize Pool`
                : null;
  // The longest run of failed tries. Past HEAL_RELOAD_AFTER the page refreshes
  // itself once, and after that says plainly that it cannot reach the game.
  const releaseHold = useRef<(() => void) | undefined>(undefined);
  const heal = useSelfHeal(
    `${game}:${clubId ?? ''}`,
    Math.max(
      loadFailures,
      ticketFailures,
      settleAttempts,
      earned.failures,
      saved ? HEAL_RELOAD_AFTER : 0
    ),
    () => releaseHold.current?.()
  );
  // A paused game comes back by itself: after the break, when the game opens
  // again, when the connection returns, and when a saved wager is answered.
  useStandingRefresh(
    (Boolean(state?.frozen) || Boolean(cannotReason) || saved || heal.unreachable) &&
      !busy &&
      !sceneBusy &&
      (!uncertain || saved),
    () => {
      void earned.refresh();
      setLoadTry((count) => count + 1);
    }
  );
  // A move the server refused stays on screen until it no longer applies: the
  // next move takes it down, and so does the end of the break, which the reads
  // above see without anyone pressing anything.
  const frozen = Boolean(state?.frozen);
  const wasFrozen = useRef(frozen);
  useEffect(() => {
    const resumed = wasFrozen.current && !frozen;
    wasFrozen.current = frozen;
    const reason = refusedMove.current;
    if (!resumed || !reason) return;
    refusedMove.current = null;
    setError((current) => (current === reason ? null : current));
  }, [frozen]);
  // A round that finished for the award the wheel link names, reopened from
  // that link (a reload during its reveal, a revisit): the server hands the
  // finished round back with the award. It is shown as it ended, and its
  // receipt takes the player back to the wheel. A visit without the link never
  // replays an old round on entry, and an open round is the game read's.
  const recovered = earned.recoveredResult;
  useEffect(() => {
    // A wager still being replayed answers for itself. One the page has
    // stopped sending is answered here, by the server's own finished round.
    if (!recovered || !uuid || !linkedAward || currentRound.current || (uncertain && !saved))
      return;
    let finished: ChoiceRound;
    try {
      finished = parseChoiceRound(recovered);
    } catch (e) {
      reportError(e, 'DiamondChoicePage.awardRecovery');
      return;
    }
    if (
      finished.status === 'open' ||
      finished.award_id !== linkedAward ||
      finished.game !== game ||
      finished.club_id !== uuid
    )
      return;
    const kept = heldStart.current;
    if (saved && kept) {
      if (kept.budget.award?.id !== finished.award_id) return;
      clearPendingBonus(user?.id ?? '', kept);
      heldStart.current = null;
      uncertainTicket.current = null;
      setUncertain(false);
      setSaved(false);
      setSettleAttempts(0);
    }
    currentRound.current = finished;
    setRound(finished);
    setCompletionId(finished.id);
  }, [recovered, uuid, linkedAward, uncertain, saved, game, user?.id]);
  const open = round?.status === 'open';
  // A won game starts itself: a short visible countdown, then the same Start
  // the button would have pressed. A finished round still on the scene keeps
  // the floor until its completion has taken the player back to the wheel.
  const finishedOnScene = Boolean(round && round.status !== 'open' && completionId === round.id);
  // Presentation only. Every gate - the exit guard, the receipt, the round the
  // scene is given - still reads `round` itself.
  const view = printed ?? round;
  const viewOpen = view?.status === 'open';
  const picks = view?.picked.length ?? 0;
  const prizes = viewOpen ? view.prizes : (state?.prizes ?? []);
  const wheelFloor = view
    ? view.wheel_minimum_payout_chips
    : earned.quote?.gameMinimumPayoutChips === undefined
      ? undefined
      : earned.quote.minimumPayoutChips;
  const payablePrizes =
    wheelFloor === undefined ? prizes : prizes.map((value) => Math.max(value, wheelFloor));
  const prize =
    view?.status === 'lost'
      ? view.payout_chips
      : view?.status === 'cashed'
        ? view.payout_chips
        : viewOpen && picks > 0
          ? payablePrizes[picks - 1]
          : 0;
  const nextPrize = viewOpen ? payablePrizes[picks] : view ? undefined : payablePrizes[0];
  // THE LADDER THE PAGE PAINTS IS THE LADDER THE SERVER PAYS (2026-09-23). A
  // round carries the contract it was sealed under, and the ladder is that
  // contract's: contract 4's road starts at 0.80x, the one before it at 1.10x.
  // This read the pre-contract-4 table for every round, so a live round's first
  // street was drawn and reckoned at a multiplier the server does not pay.
  //
  // CONTRACT 6 (Dan, 2026-10-11): the road has no fixed table. Its ladder is
  // derived from the round's own floor, so the page paints the prizes the round
  // (or, before Start, the quote) was dealt, over its stake.
  const quoteChips = state && validBonusBudget(budget) ? bet / state.diamonds_per_chip : undefined;
  const quotedCoinRoad = game === 'crossing' && isRoadCoinVersion(state?.payout_version);
  // A coin road's first street is 0.80x (contract 7: the sure street) or, on a
  // contract-6 quote, 1.6B - L with L from half to just under 0.80: 0.80x to 1.10x. A quote whose first prize is not that is
  // a quote for another stake, and painting it over this one would print
  // nonsense multipliers; the reference road stands in until the quote catches up.
  const quoteFits =
    quoteChips !== undefined &&
    state !== null &&
    state.prizes.length > 0 &&
    state.prizes[0] / quoteChips >= 0.8 &&
    (state.payout_version === 8 && earned.quote
      ? Math.abs(
          state.prizes[0] -
            Math.max(1.05 * quoteChips, earned.quote.minimumPayoutChips + 0.05 * quoteChips)
        ) <
        Math.max(1, quoteChips) * 1e-10
      : state.prizes[0] / quoteChips <= 1.1);
  const quoteLadder: readonly number[] = quotedCoinRoad
    ? quoteFits
      ? roadCoinLadderCents(state.prizes, quoteChips)
      : ROAD_COIN_REFERENCE_CENTS
    : ROAD;
  const coinRoad = round ? isRoadCoinVersion(round.payout_version) : quotedCoinRoad;
  const ladder = game !== 'crossing' ? undefined : round ? roadRoundLadder(round) : quoteLadder;
  const roadEnd =
    game === 'crossing' && round?.status !== 'open' && round?.proof && ladder
      ? // The coin road states where it ended, and this device re-flips every
        // coin from the revealed seed to check it (verifyChoiceRoundDetailed).
        isRoadCoinVersion(round.payout_version)
        ? (round.proof.road_end ?? null)
        : ladder.filter((target) =>
            round.payout_version === 5
              ? roadSurvivesV5(
                  BigInt(round.proof!.road_roll),
                  ladder.map((multiplier) => (round.bet_chips * multiplier) / 100),
                  ladder.indexOf(target) + 1,
                  round.minimum_payout_chips ?? 0
                )
              : roadSurvives(
                  BigInt(round.proof!.road_roll),
                  target,
                  round.bet_chips,
                  round.minimum_payout_chips ?? 0
                )
          ).length
      : null;
  const roadMultiplier = ladder && roadEnd !== null && roadEnd > 0 ? ladder[roadEnd - 1] : 0;
  const payableRoadEnd = Math.min(roadEnd ?? 0, round?.max_steps ?? 0);
  /** ONE NAME PER OUTCOME. Where the road really ended, said the one way the
   * scene, the readout, the receipt and the history row all say it. */
  const roadEnded =
    roadEnd === null || !ladder
      ? null
      : roadEnd >= ladder.length
        ? `The Donkey Would Have Crossed Every Street, To ${multiplierCopy(roadMultiplier)}`
        : roadEnd <= picks
          ? `Street ${roadEnd + 1} Was The Crash`
          : `The Donkey Would Have Made It To Street ${roadEnd} At ${multiplierCopy(roadMultiplier)}`;
  const bookedAt =
    picks > 0 && ladder ? multiplierCopy(ladder[Math.min(picks, ladder.length) - 1]) : null;
  /**
   * HOW FAR YOU WOULD HAVE GOT (Dan, 2026-10-11: "WHEN A USER 'BOOKS THE WIN'
   * IT SHOULD SHOW THEM HOW FAR THEY 'WOULD OF GOTTEN'"). One headline for a
   * booked crossing, said the same way on the readout and on the receipt: the
   * street the next coins would have carried the donkey to, or that the very
   * next coin was the smash.
   */
  const wouldHaveGot =
    game !== 'crossing' || round?.status !== 'cashed' || roadEnd === null || !ladder
      ? null
      : picks >= ladder.length
        ? // Booked on the last street: there is nowhere further to go.
          `You Crossed Every Street`
        : roadEnd >= ladder.length
          ? `You Would Have Crossed Every Street, To Street ${ladder.length} At ${multiplierCopy(roadMultiplier)}`
          : roadEnd <= picks
            ? `You Got Out Just In Time: Street ${picks + 1} Was A Hit`
            : `You Would Have Got To Street ${roadEnd} At ${multiplierCopy(roadMultiplier)}, Then Been Hit On Street ${roadEnd + 1}`;
  /** A finished coin road's sealed coins, in the order they were flipped. */
  const coinsFlipped =
    coinRoad && round?.status !== 'open' && Array.isArray(round?.proof?.coins)
      ? coinCopy(round.proof.coins)
      : null;
  // WHERE THE PROOF IS SAID. This round's own verdict, the hash it was sealed
  // with, and the fingerprint of the round being sealed for next time: all of
  // it goes into text that already exists.
  const verdict = autoVerdict && autoVerdict.id === round?.id ? autoVerdict.verdict : null;
  const roundVerified = verdict === null ? null : choiceRoundVerified(verdict);
  const finished = Boolean(round && round.status !== 'open');
  const sealedNow = open ? round.server_seed_hash : (ticket?.hash ?? null);
  const proofTitle =
    roundVerified === true
      ? 'Round Proof · Verified'
      : sealedNow
        ? `Round Proof · Sealed ${sealedNow.slice(0, 8)}`
        : 'Round Proof';
  /** The one sentence a verdict is ever said in, wherever it is said. */
  const checkNames = (result: ChoiceVerdict) =>
    `Seal ${result.seal ? 'Ok' : 'Differs'}, Draw ${result.draw ? 'Ok' : 'Differs'}, Ladder ${
      result.prizes ? 'Ok' : 'Differs'
    }, Chips ${result.payout ? 'Ok' : 'Differs'}`;
  /** A finished round in Recent Rounds, named the way the scene named it. */
  const historyRow = (item: ChoiceRound) => {
    const upgrade =
      earnedReceiptBudget(item as unknown as Record<string, unknown>)?.award?.boostMultiplier === 2
        ? 'Super · '
        : '';
    if (game !== 'crossing')
      return `${upgrade}${item.status === 'cashed' ? 'Win Booked' : 'Round Over'}`;
    const rungs = roadRoundLadder(item);
    const street = item.picked.length;
    if (item.status !== 'cashed')
      return `${upgrade}Hit At Street ${street}${item.payout_chips > 0 ? ' · Guarantee Paid' : ''}`;
    return `${upgrade}Booked At Street ${street}${
      rungs && street > 0 ? ` · ${multiplierCopy(rungs[Math.min(street, rungs.length) - 1])}` : ''
    }`;
  };
  const status = saved
    ? 'Saved'
    : uncertain
      ? 'Settling'
      : busy || pendingAction
        ? pendingAction === 'cross'
          ? 'Crossing'
          : pendingAction === 'reveal'
            ? 'Revealing'
            : pendingAction === 'book'
              ? 'Booking Win'
              : 'Starting'
        : viewOpen
          ? 'In Play'
          : view?.status === 'cashed'
            ? 'Win Booked'
            : view?.status === 'lost'
              ? game === 'crossing'
                ? `Hit At Street ${picks}`
                : 'Round Over'
              : 'Ready';
  // A WON GAME IS PLAYED BEFORE THE PLAYER LEAVES (owner ruling 2026-12-22).
  // The hold is on from the moment the page opens until it knows there is no
  // game owed: while the award is being read, while a ticket is being dealt,
  // while the page reconnects, and for as long as the game is unplayed or in
  // flight. It lets go only when the game cannot start (cannotReason, or an
  // award the server refused), or when the page has refreshed itself and still
  // cannot reach the game: a player is never trapped on a game that cannot be
  // played. A finished round's receipt takes the player back to the wheel, so
  // the next award does not hold while that receipt is on the scene.
  // Until the award is read, a page opened from the wheel's Play Game holds:
  // the address names the game it owes. A plain visit holds once it knows.
  const awardOwed =
    (Boolean(earned.award) && !finishedOnScene) ||
    (earned.requested && !round && (earned.loading || Boolean(earned.error)));
  // A wager the page has stopped sending keeps the plate shut, so it cannot
  // hold the player either: that game cannot be played from this document.
  const cannotPlay = Boolean(cannotReason) || refusal.refused || saved;
  const holding = mustPlayHold({
    inFlight: busy || open || sceneBusy || (uncertain && !saved),
    owed: awardOwed,
    cannotPlay,
    unreachable: heal.unreachable,
  });
  const releaseGuard = useLiveBonusGuard(holding, () => setError(PLAY_TO_CONTINUE));
  releaseHold.current = releaseGuard;
  // The wheel holds its own exits for this award; it reads here whether the
  // game can be played at all.
  const awardId = earned.award?.id;
  useEffect(() => {
    if (!awardId) return;
    if (cannotPlay || heal.unreachable) markAwardUnplayable(awardId);
    else clearAwardUnplayable(awardId);
  }, [awardId, cannotPlay, heal.unreachable]);
  const standing =
    open || sceneBusy || finishedOnScene
      ? null
      : heal.unreachable
        ? {
            tone: 'paused' as const,
            title: 'Cannot Be Reached Right Now',
            detail: UNREACHABLE_DETAIL,
          }
        : cannotReason
          ? { tone: 'paused' as const, title: cannotReason, detail: SAVED_DETAIL }
          : uncertain || saved || restartOwed || heal.resuming
            ? { tone: 'resuming' as const, title: RESUMING_TITLE, detail: RESUMING_DETAIL }
            : null;
  /** The setup's own exits (the wheel, the marketplace, Earn Diamonds) let go of
   * the hold and leave. The setup is disabled while a start, a replay or a
   * re-send is out and is off screen while a round is on the board, so no exit
   * is ever taken with money in flight; the ref covers a press that lands in
   * the moment between a start going out and the page drawing it. */
  const leave = (to: string) => {
    if (busyRef.current) return;
    releaseGuard();
    navigate(to);
  };
  // EVERY CHOICE NAMES ITS CHIPS. The game is one decision - take this amount
  // or risk it for that one - and until now neither number was on the plate the
  // player pressed. Both read from `view`, so they change on the landing the
  // scene shows, never on the answer the server gave before it.
  const bookable = viewOpen && picks > 0 ? gameChips(prize ?? 0) : null;
  // The second plate books the win and does nothing else: it never refreshes,
  // it names the chips that press would book, and it is live only once a safe
  // move has been made. Every read the page needs, it makes by itself.
  const cashLabel = bookable === null ? 'Book The Win' : `Book ${bookable}`;
  const canBook = open && picks > 0 && !busy && !sceneBusy && !uncertain;
  const crossable = game === 'crossing' && viewOpen && nextPrize !== undefined ? nextPrize : null;
  // History is available for proof, but must not replay an old collision on entry.
  const sceneRound = round?.id === completionId ? round : null;
  const phase = sceneRound?.status ?? 'idle';
  // The chips the next round would stake, and the chips the round on the scene did.
  const entryChips = state && validBonusBudget(budget) ? bet / state.diamonds_per_chip : undefined;
  const stakeChips = sceneRound?.bet_chips ?? entryChips;
  // What any loss or un-cashed round pays, shown before Start. The server's own
  // quote speaks for an award; the round on the board, open or finished,
  // carries its own sealed floor (a booked loss reads beside the floor it was
  // paid); ordinary play keeps the tenth the server enforces and every receipt
  // verifies.
  const standardFloor = (() => {
    if (entryChips === undefined || !state) return null;
    try {
      // Ordinary play pays for its whole stake, so the diamonds it paid ARE the
      // stake: fn_diamond_bonus_floor then keeps half of it.
      return diamondBonusFloor(entryChips, 1, bet, state.diamonds_per_chip);
    } catch {
      return null;
    }
  })();
  // The round on the board, open or finished. An open round reads off the
  // landing the scene is showing; a finished one keeps its floor and its chips
  // on screen until its receipt has taken the player back to the wheel.
  const boardRound = viewOpen ? view : sceneRound;
  const gameFloor = boardRound
    ? boardRound.payout_version === 5 ||
      boardRound.payout_version === 9 ||
      isRoadCoinVersion(boardRound.payout_version)
      ? choiceLossGuarantee(
          boardRound.prizes,
          boardRound.picked.length - (boardRound.status === 'lost' ? 1 : 0),
          boardRound.minimum_payout_chips ?? 0
        )
      : (boardRound.minimum_payout_chips ?? 0)
    : earned.quote
      ? earned.quote.minimumPayoutChips
      : earned.ready && !earned.award
        ? standardFloor
        : null;
  const sealedWheelFloor =
    boardRound && 'wheel_minimum_payout_chips' in boardRound
      ? Number(boardRound.wheel_minimum_payout_chips)
      : 0;
  const guaranteedChips = gameFloor === null ? null : Math.max(gameFloor, sealedWheelFloor);
  const guaranteedSuper = boardRound ? upgraded : earned.quote?.guarantee === 'super';
  const promise = earned.quote ? guaranteeCopy(game, earned.quote) : null;
  // The finished round's receipt is on screen, taking the player back to the
  // wheel. One condition, read by the receipt itself and by the scene behind it.
  const receiptShowing = Boolean(
    round &&
    round.status !== 'open' &&
    completionId === round.id &&
    revealedId === round.id &&
    !uncertain &&
    !busy
  );
  /**
   * ONE SPOKEN LINE PER STREET. The scene's readout, its bust stamp and the
   * paragraphs below were four live regions between them, so a hit was read
   * out three or four times over, all of it before the car had moved, and a
   * safe street announced a new cash-out value without ever saying which
   * street had been crossed. The page keeps the one polite region now, and a
   * crossing in play carries this sentence in it: built from `view`, so it
   * changes when the scene says the donkey landed, in the words the sighted
   * player reads.
   */
  const crossingSpoken =
    game === 'crossing' && viewOpen
      ? [
          picks === 0 ? 'The Crossing Is Open.' : `Street ${picks} Crossed.`,
          nextPrize === undefined
            ? `The Final Street. Book ${gameChips(prize ?? 0)} Chips Now.`
            : picks === 0
              ? `The First Street Pays ${gameChips(nextPrize)} Chips.`
              : `Book ${gameChips(prize ?? 0)} Chips Now Or Cross For ${gameChips(nextPrize)}.`,
          guaranteedChips === null ? '' : `A Hit Pays ${gameChips(guaranteedChips)}.`,
        ]
          .filter(Boolean)
          .join(' ')
      : null;
  return (
    <div
      className={`${styles.page} ${styles.fullscreenPage} ${styles.choicePage}`}
      data-choice-game={game}
    >
      {/* No exit is printed while a game is owed or in flight. */}
      {!holding && (
        <button
          type="button"
          className={styles.back}
          onClick={() => navigate(`/clubs/${clubId}/diamond-games`)}
        >
          ‹ Diamond Spins
        </button>
      )}
      {!holding && <DiamondSpinsTabs clubId={clubId ?? ''} />}
      <GameConsole
        game={game}
        collapseSetup
        setup={
          // The setup describes the next entry. A round on the board, open or
          // finished, is the only game this page plays until its receipt has
          // taken the player back, so the setup waits off screen: it never says
          // "Win This Game" over a reveal, nor opens a next award's offer on it.
          !open &&
          !finishedOnScene && (
            <BonusSetup
              game={game}
              guarantee={earned.quote}
              budget={budget}
              entryReady={earned.ready}
              awardLoading={earned.loading}
              awardError={earned.error}
              onChange={setBudget}
              diamonds={state?.diamonds ?? null}
              disabled={busy || uncertain || restartOwed}
              clubId={clubId ?? ''}
              leave={leave}
              held={holding}
            />
          )
        }
        title={title}
        help={
          <PageHelp
            title={title}
            summary={
              game === 'mines'
                ? 'Pick Hidden Gems On The Board. Every Safe Pick Raises Your Prize, And You Can Book The Win After Any Safe Pick.'
                : 'Guide The Donkey Across The Road. Each Safe Crossing Raises Your Prize, And You Can Book The Win After Any Street.'
            }
            steps={[
              ...(game === 'crossing' && finished
                ? [
                    {
                      title: 'Your Booked Route',
                      body: `${wouldHaveGot ?? roadEnded ?? ''}${coinsFlipped ? ` Coins: ${coinsFlipped}.` : ''}`,
                    },
                  ]
                : []),
              {
                title: 'Your Numbers',
                body: 'Your Entry, The Guaranteed Minimum And The Prize So Far, Updated As You Play.',
                target: '[data-game-console] dl',
              },
              {
                title: 'Play',
                body:
                  game === 'mines'
                    ? 'Tap A Diamond To Start. After A Safe Pick, Tap Another Diamond Or Book Your Win.'
                    : 'The Plates At The Foot Of The Game Start A Round And Book Your Win.',
                target: '[data-game-actions]',
              },
            ]}
          >
            {promise && <p className="sc-copy">{promise}</p>}
            <GamePanel title="Your Game" pill="Rules" foot="foot">
              <p className="sc-copy">
                {game === 'mines'
                  ? `${ONE_SETTING.mines} Pick Hidden Gems On The Board; Every Safe Pick Raises Your Prize. Book The Win After Any Safe Pick, And The Remaining Mines Are Then Revealed. A Mine Ends The Round And Pays The Guaranteed Minimum.`
                  : `Guide The Donkey Across The Road. ${ONE_SETTING.crossing(ladder ?? quoteLadder)} Each Safe Crossing Raises Your Prize. Book The Win After Any Street. A Hit Ends The Round And Pays The Guaranteed Minimum. Traffic Animation Does Not Change The Outcome.`}
              </p>
              {game === 'crossing' ? (
                <p className="sc-copy">
                  {coinRoad
                    ? 'Every Street Is Sealed Before You Start. When You Book The Win You See How Far You Would Have Got.'
                    : 'Where The Donkey Would Be Hit Is Sealed Before You Start; Your Only Choice Is When To Book.'}
                </p>
              ) : null}
              <p className="sc-copy">
                One Setting For Every Round. Nobody Picks A Difficulty; It Is Built Into The Payout.
                Any Loss, And Any Round You Do Not Cash Out, Pays At Least The Guaranteed Minimum
                Shown Before You Start. New Rounds Keep At Least Half The Last Safe Prize.
              </p>
              <p className="sc-copy">
                Your Round Is Saved If You Leave. Reaching The Round Limit Books Your Win
                Automatically.
              </p>
              <p className="sc-copy">
                Chip Prizes Are Estimates Until Booked. A Fraction Of A Cent Is Rounded Up Or Down
                When The Win Is Booked.
              </p>
            </GamePanel>
            <GamePanel title={proofTitle} pill="Sealed" foot="foot">
              <p className={`sc-copy ${styles.proofHash}`}>
                {finished ? 'Next Ticket: ' : 'Sealed Before Play: '}
                {open ? round.server_seed_hash : (ticket?.hash ?? 'Preparing Your Ticket')}
              </p>
              <label className={styles.seedField}>
                Your Seed
                <input
                  className={styles.seedInput}
                  // An open round shows the seed it was sealed with, even one read back
                  // from the server; before a round, the seed the next one will use.
                  value={open ? round.client_seed : seed}
                  maxLength={64}
                  disabled={busy || open || uncertain}
                  onChange={(e) => setSeed(e.target.value)}
                  onBlur={(e) => {
                    if (!e.target.value.trim()) setSeed(randomClientSeed());
                  }}
                  aria-label="Your Seed"
                />
              </label>
              {round?.proof ? (
                <p className={`sc-copy ${styles.proofHash}`}>
                  This Round Was Sealed As: {round.server_seed_hash}
                </p>
              ) : null}
              {round?.proof ? (
                <button
                  type="button"
                  className={styles.back}
                  onClick={async () => {
                    try {
                      const result = await verifyChoiceRoundDetailed(round);
                      if (
                        mounted.current &&
                        !busyRef.current &&
                        currentRound.current?.id === round.id
                      )
                        setVerified(result);
                    } catch (e) {
                      reportError(e, 'DiamondChoicePage.verify');
                      if (
                        mounted.current &&
                        !busyRef.current &&
                        currentRound.current?.id === round.id
                      )
                        setVerified({ seal: false, draw: false, prizes: false, payout: false });
                    }
                  }}
                >
                  Verify Revealed Outcome
                </button>
              ) : null}
              {verified !== null ? (
                <p className="sc-copy">
                  {choiceRoundVerified(verified)
                    ? 'The Revealed Outcome And Chip Prize Match The Sealed Round.'
                    : `The Outcome Could Not Be Verified. ${checkNames(verified)}.`}
                </p>
              ) : null}
            </GamePanel>
            <GamePanel title="Recent Rounds" pill="Saved" foot="foot">
              {(state?.history ?? []).length === 0 ? (
                <p className="sc-copy">Your Completed Rounds Will Appear Here.</p>
              ) : (
                state?.history.map((item) => (
                  <div className={styles.row} key={item.id}>
                    <span className="sc-label">{historyRow(item)}</span>
                    <span className="sc-ink--gold">{gameChips(item.payout_chips)} Chips</span>
                  </div>
                ))
              )}
            </GamePanel>
          </PageHelp>
        }
        pill={status === 'Ready' ? '' : status}
        pillInk={round?.status === 'cashed' ? 'green' : 'blue'}
        bays={[
          bonusPrizeBay(
            guaranteedChips,
            receiptShowing && round ? round.payout_chips : null,
            guaranteedSuper,
            view
              ? (earnedReceiptBudget(view as unknown as Record<string, unknown>)?.award
                  ?.entryDiamonds ?? view.bet_diamonds)
              : earned.loading
                ? null
                : (budget.award?.entryDiamonds ?? budget.base)
          ),
          {
            label: game === 'mines' ? 'Revealed' : 'Street',
            value: String(picks),
            disabled: true,
          },
          { label: 'Current Prize', value: gameChips(prize ?? 0), ink: 'gold' },
          {
            label: 'Next Prize',
            value: nextPrize === undefined ? 'N/A' : gameChips(nextPrize),
            ink: 'gold',
          },
        ]}
        secondary={
          game === 'mines' && (!open || !picks)
            ? undefined
            : {
                label: pendingAction === 'book' ? 'Booking Win' : cashLabel,
                // Gold is value on this panel: the prize bays and the plate that books it.
                ink: 'gold',
                'aria-label':
                  pendingAction === 'book' || bookable === null
                    ? undefined
                    : `Book The Win For ${bookable} Chips`,
                // Inside the tap: the one place an iOS switch haptic is granted.
                onClick: () => {
                  if (!canBook) return;
                  triggerHaptic('selection');
                  void act('cashout', null);
                },
                // In flight: the plate keeps the player's focus. Unavailable: it does
                // not. A wager the page is still settling, and a board with no win on
                // it to book, are both unavailable.
                disabled: uncertain || bookable === null,
                'aria-disabled': busy || sceneBusy || undefined,
              }
        }
        primary={
          game === 'mines'
            ? undefined
            : {
                label:
                  pendingAction === 'cross'
                    ? 'Crossing'
                    : viewOpen
                      ? game === 'crossing'
                        ? crossable === null
                          ? 'Cross Street'
                          : `Cross For ${gameChips(crossable)}`
                        : 'Choose A Tile'
                      : waitSeconds > 0
                        ? `Ready In ${waitSeconds}s`
                        : 'Start Round',
                'aria-label':
                  pendingAction === 'cross' || crossable === null
                    ? undefined
                    : `Cross Street ${picks + 1} For ${gameChips(crossable)} Chips`,
                onClick: () => {
                  if (!open) {
                    // Inside the tap: a phone only allows a buzz here, not when the
                    // server answers.
                    triggerHaptic('medium');
                    void start().then((opened) => {
                      if (opened?.status === 'open' && opened.picked.length === 0)
                        void act('pick', 0, opened);
                    });
                    return;
                  }
                  triggerHaptic('selection');
                  void act('pick', picks);
                },
                disabled: uncertain || (!open && (blocked || !ticket)),
                'aria-disabled': busy || sceneBusy || undefined,
              }
        }
      >
        {standing && <GameStanding {...standing} />}
        <ChoiceScene
          game={game}
          roundId={sceneRound?.id}
          onSettled={() => {
            setPrinted(null);
            setPendingAction(null);
            setSceneBusy(false);
            if (sceneRound && sceneRound.status !== 'open') setRevealedId(sceneRound.id);
          }}
          // The scene reached the beat it was holding: the console prints the
          // confirmed round from here on.
          onMoment={() => {
            setPrinted(null);
            setPendingAction(null);
            // THE BEATS ARE THE SCENE'S, AND SO ARE THEIR SOUNDS (2026-09-26).
            // The scene is the only thing that knows where the donkey is, so it
            // plays each beat's sound and buzz itself, on the frame that shows
            // it (ChoiceScene's commit): the landing tick, the hit's horn and
            // impact, the booked sting. The page used to play them here as
            // well; one owner means no beat is ever heard twice.
          }}
          // Nothing is looking at the road while the receipt stands over a
          // finished round.
          paused={receiptShowing}
          moving={moving}
          phase={phase}
          picked={sceneRound?.picked ?? []}
          mines={sceneRound?.proof?.mine_cells ?? null}
          roadEnd={sceneRound ? roadEnd : null}
          busy={busy || uncertain || (game === 'mines' && !open && (blocked || !ticket))}
          pendingMine={pendingMine}
          onPick={async (cell) => {
            if (game === 'mines' && phase !== 'open' && phase !== 'idle') return;
            if (game === 'mines' && phase === 'idle' && currentRound.current?.status !== 'open') {
              if (!ticket || blocked || busyRef.current || uncertain) return;
              setPendingMine(cell);
              sessionStorage.setItem(mineIntentKey, `${ticket.id}:${cell}`);
              const opened = await start();
              if (opened?.status === 'open' && opened.picked.length === 0)
                await act('pick', cell, opened);
            } else {
              if (game === 'mines') setPendingMine(cell);
              await act('pick', cell);
              if (mounted.current) setPendingMine(null);
            }
          }}
          ladder={
            game === 'crossing'
              ? sceneRound
                ? roadRoundLadder(sceneRound)
                : quoteLadder
              : undefined
          }
          prizes={game === 'mines' ? payablePrizes : sceneRound ? sceneRound.prizes : prizes}
          betChips={stakeChips}
          floorChips={guaranteedChips}
          superFloor={guaranteedSuper}
          sealed={ticket?.hash.slice(0, 8)}
          payoutChips={
            sceneRound && sceneRound.status !== 'open' ? sceneRound.payout_chips : undefined
          }
        />
        <div className={styles.readout} aria-live="polite" aria-atomic="true">
          {crossingSpoken ? <p className="sr-only">{crossingSpoken}</p> : null}
          {error && !(game === 'mines' && error === RECONNECTING && (earned.gameState || open)) ? (
            CALM.has(error) ? (
              <p className="sc-copy">{error}</p>
            ) : (
              <p className="sc-copy sc-ink--red">{error}</p>
            )
          ) : null}
          {view?.status === 'cashed' && game === 'crossing' ? null : view?.status === 'cashed' ? (
            <>
              <strong className="sc-ink--gold">{gameChips(view.payout_chips)} Chips Booked</strong>
              {wouldHaveGot ? (
                <strong className="sc-ink--gold" data-would-have-got="true">
                  {wouldHaveGot}
                </strong>
              ) : null}
              {coinsFlipped ? <p className="sc-copy">Sealed Coins: {coinsFlipped}</p> : null}
              <p className="sc-copy">
                {game === 'mines'
                  ? 'All Remaining Mines Are Revealed. Your Win Is Saved.'
                  : `${bookedAt === null ? 'Your Win Is Booked.' : `Booked At Street ${picks} At ${bookedAt}.`}${roadEnded === null ? '' : ` ${roadEnded}.`}${payableRoadEnd < (roadEnd ?? 0) ? ` Your Round Would Have Booked At Its Street ${payableRoadEnd} Limit First.` : ''}`}{' '}
                {game === 'crossing' && !coinRoad && payableRoadEnd > 0 && view.proof && ladder ? (
                  <SealedPrize
                    serverSeed={view.proof.server_seed}
                    clientSeed={view.client_seed}
                    nonce={view.nonce}
                    betChips={view.bet_chips}
                    multiplierCents={ladder[payableRoadEnd - 1]}
                    roundingStep={payableRoadEnd}
                  />
                ) : null}
              </p>
            </>
          ) : view?.status === 'lost' ? (
            <p className="sc-copy">
              {game === 'mines'
                ? `A Mine Ended This Round. All Mines Are Revealed. ${gameChips(view.payout_chips)} Chips Booked.`
                : `Hit At Street ${picks}. Your Guaranteed ${gameChips(view.payout_chips)} Chips Are Booked.`}
            </p>
          ) : viewOpen ? null : ( // errors and for the result. // the decision itself needed on a 375px phone. The region stays for // sentence repeating them without the amounts was a line of screen // move and what it pays ("Book 1.45", "Cross For 1.85"), so a // AN OPEN ROUND SAYS ITSELF ON THE PLATES. Both of them name the
            <p className="sc-copy">
              {!earned.ready
                ? (earned.error ??
                  (earned.loading
                    ? 'Checking Your Wheel Award'
                    : 'Win This Game On Diamond Spins To Play.'))
                : !state
                  ? 'Loading Your Game'
                  : !hasEntryQuote
                    ? 'Checking Your Entry'
                    : blocked
                      ? state.frozen
                        ? 'Games Are Paused For Maintenance. Play Resumes By Itself After The Break.'
                        : state.diamonds < bonusWalletDebit(budget)
                          ? 'Not Enough Diamonds For This Bet'
                          : !state.is_member
                            ? 'Join The Club To Play'
                            : !state.available
                              ? 'This Game Is Not Open Here Yet'
                              : 'This Bet Is Not Available Right Now'
                      : game === 'mines' || budget.award
                        ? null
                        : `${promise ?? `${compactChips(bet)} Diamonds To Play.`} ${state.max_steps} Streets In This Round.`}
            </p>
          )}
        </div>
      </GameConsole>
      {receiptShowing && round && (
        <BonusCompletion
          key={round.id}
          clubId={clubId ?? ''}
          clubUuid={uuid}
          awardId={round.award_id ?? null}
          chips={round.payout_chips}
          stakeChips={round.bet_chips}
          // Neither game's receipt sings: each scene has already said what
          // happened in its own beat (the crossing's landing, the Mines board's
          // booked sting on a cash-out, 2026-09-26), and a lost round is not a
          // win either. The receipt adds no second chord or buzz.
          silent={game === 'crossing' || game === 'mines' || round.status === 'lost'}
          eyebrow={
            round.status === 'lost'
              ? round.payout_chips > 0
                ? 'Guarantee Paid'
                : 'Round Over'
              : undefined
          }
          detail={
            game === 'mines'
              ? 'All Remaining Mines Have Been Revealed.'
              : round.status === 'lost'
                ? `Hit At Street ${round.picked.length}.`
                : `${bookedAt === null ? 'Your Win Is Booked.' : `Street ${picks} At ${bookedAt}`}${roadEnded === null ? '' : `; ${roadEnded}`}.`
          }
          // HOW FAR YOU WOULD HAVE GOT, on a line of its own above the receipt's
          // sentence (Dan, 2026-10-11), so a booked crossing never hides it.
          headline={
            wouldHaveGot && bookedAt
              ? `Booked On Street ${picks} At ${bookedAt}. ${wouldHaveGot}.`
              : undefined
          }
          // The street the donkey reached (or was hit on), or the gems found:
          // a lost Mines round's last pick was the mine.
          game={game}
          figure={
            game === 'mines' && round.status === 'lost'
              ? Math.max(0, round.picked.length - 1)
              : round.picked.length
          }
          proof={
            roundVerified === null
              ? undefined
              : roundVerified
                ? `Sealed Before Play (${round.server_seed_hash.slice(0, 8)}) And Verified On This Device.`
                : 'This Round Did Not Verify On This Device And Has Been Reported.'
          }
        />
      )}
    </div>
  );
}
