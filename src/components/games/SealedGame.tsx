/**
 * THE SEALED PLAY-OUT: Diamond Crash, Donkey Cross and Diamond Mines from wheel
 * contract 7 (owner rulings 2026-12-22 and 2026-12-23).
 *
 * One press starts the game. The server draws it, pays it and closes it in that
 * one transaction, and this page then plays the receipt through the same scenes
 * the games have always used: the flight climbs and stops, the donkey crosses
 * and stops, the gems open and stop, on the prize that was paid. There is no
 * round left open, so there is nothing to abandon, settle or cash out.
 *
 * What can go wrong is one request: a ticket that is not dealt, or a start whose
 * answer is lost. Both go again by themselves with the request that was saved,
 * and the server answers a repeat with the same receipt. The exits are held
 * until the game has been played (mustPlayHold), exactly as on the live games.
 */
import { cutFixed } from '../../utils/format';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useAutoSettle, useStandingRefresh } from '../../hooks/useAutoSettle';
import { useLiveBonusGuard } from '../../hooks/useLiveBonusGuard';
import { useMeasuredWidth } from '../../hooks/useMeasuredWidth';
import { useSceneBudget } from '../../hooks/useSceneBudget';
import { HEAL_RELOAD_AFTER, useSelfHeal } from '../../hooks/useSelfHeal';
import {
  BonusRefusal,
  BonusUnreadable,
  DiamondBonusService,
  type BonusStart,
} from '../../services/DiamondBonusService';
import { pendingBonus, PriorBonusPending } from '../../services/diamondBonusRecovery';
import DiamondGamesService from '../../services/DiamondGamesService';
import { triggerHaptic } from '../../services/HapticService';
import {
  WheelBonusEntryService,
  type EarnedGameAward,
} from '../../services/WheelBonusEntryService';
import { getAnimationSpeed } from '../../utils/animationSpeed';
import { gameChips } from '../../utils/bonusGameBudget';
import { CHOICE_MODE } from '../../utils/diamondChoiceMath';
import { diamondGameTitle } from '../../utils/diamondGameTitles';
import {
  clearAwardUnplayable,
  markAwardUnplayable,
  mustPlayHold,
  PLAY_TO_CONTINUE,
  RESUMING_DETAIL,
  RESUMING_TITLE,
  SAVED_DETAIL,
  UNREACHABLE_DETAIL,
} from '../../utils/diamondSpinsHold';
import { reportError } from '../../utils/errorReporter';
import {
  ceilingLabel,
  playOutMs,
  sealedRound,
  type SealedQuote,
  type SealedRound,
} from '../../utils/sealedGame';
import { randomClientSeed } from '../../utils/wheelFairness';
import styles from '../../pages/diamondGames.module.css';
import CrashCurve from '../crash/CrashCurve';
import PageHelp from '../help/PageHelp';
import BonusCompletion from './BonusCompletion';
import ChoiceScene from './ChoiceScene';
import { GameConsole } from './GameConsole';
import GameStanding from './GameStanding';

/** One street or one tile. The scenes finish a move well inside it. */
export const STEP_MS = 1500;
type SealedGameName = 'crash' | 'crossing' | 'mines';

const COPY: Record<SealedGameName, { start: string; playing: string; summary: string }> = {
  crash: {
    start: 'Launch',
    playing: 'Climbing',
    summary:
      'Press Launch Once. The Flight Climbs By Itself And Pays The Multiple It Stops On, Never Less Than 1.5x.',
  },
  crossing: {
    start: 'Start Crossing',
    playing: 'Crossing',
    summary:
      'Press Start Crossing Once. The Donkey Crosses By Itself And Pays The Last Street It Reaches, Never Less Than 1.5x.',
  },
  mines: {
    start: 'Open The Board',
    playing: 'Opening',
    summary:
      'Press Open The Board Once. Gems Open By Themselves And Pay The Last One Shown, Never Less Than 1.5x.',
  },
};

export interface SealedEntry {
  /** A won game that has not been played. */
  award?: EarnedGameAward;
  quote?: SealedQuote;
  /** Or a receipt the page recovered: it was played and paid, and still has to be shown. */
  round?: SealedRound;
}

export default function SealedGame({
  clubId,
  clubUuid,
  game,
  entry,
}: {
  clubId: string;
  clubUuid: string;
  game: SealedGameName;
  entry: SealedEntry;
}) {
  const { user } = useAuthUser();
  const navigate = useNavigate();
  const [{ award, quote }, setEntry] = useState(entry);
  const [ticket, setTicket] = useState<{ id: string; hash: string } | null>(null);
  const [ticketFailures, setTicketFailures] = useState(0);
  const [round, setRound] = useState<SealedRound | null>(entry.round ?? null);
  const [starting, setStarting] = useState(false);
  const [settleAttempts, setSettleAttempts] = useState(0);
  const [unsettled, setUnsettled] = useState(false);
  const [saved, setSaved] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  /** Streets or tiles the scene has finished showing: the prize bay follows the picture. */
  const [landed, setLanded] = useState(0);
  const [ended, setEnded] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const held = useRef<BonusStart | null>(null);
  const resend = useRef<BonusStart | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** The award as the server has it now: still to play, or played on another device. */
  const reread = useCallback(async () => {
    if (!award) return;
    try {
      const mode = game === 'crash' ? undefined : CHOICE_MODE[game];
      const next = await WheelBonusEntryService.state(clubUuid, game, false, mode, award.id);
      if (!mounted.current || !next.award) return;
      if (next.award.result) {
        const played = sealedRound(next.award.result);
        if (played) setRound((current) => current ?? played);
      } else if (next.quote?.sealed) setEntry({ award: next.award, quote: next.quote.sealed });
    } catch (error) {
      reportError(error, 'SealedGame.reread');
    }
  }, [award, clubUuid, game]);

  const deal = useCallback(async () => {
    try {
      const c = await DiamondGamesService.commit(game);
      if (!mounted.current) return;
      if (!c.ok || !/^[a-f0-9]{64}$/.test(c.server_seed_hash)) throw new Error('No Game Ticket');
      setTicket({ id: c.commit_id, hash: c.server_seed_hash });
      setTicketFailures(0);
    } catch (error) {
      reportError(error, 'SealedGame.ticket');
      if (mounted.current) setTicketFailures((n) => n + 1);
    }
  }, [game]);

  // A start this browser sent and never heard back from goes first: the server
  // answers it with the game it already played, or plays it now.
  useEffect(() => {
    if (entry.round) return;
    const prior = pendingBonus(user?.id ?? '', clubUuid, game);
    if (prior) {
      held.current = prior;
      setUnsettled(true);
    } else void deal();
  }, [clubUuid, deal, entry.round, game, user?.id]);
  useAutoSettle(ticketFailures > 0 && !ticket && !round && !unsettled, ticketFailures, async () => {
    await deal();
    return true;
  });

  const send = useCallback(
    async (request: BonusStart) => {
      if (busy.current) return false;
      busy.current = true;
      held.current = request;
      setStarting(true);
      setNotice(null);
      try {
        const raw = (await DiamondBonusService.start(request, user?.id ?? '')) as Record<
          string,
          unknown
        >;
        const next = sealedRound(raw);
        if (!next) throw new BonusUnreadable(new Error('The Sealed Game Did Not Verify'), true);
        if (!mounted.current) return true;
        held.current = null;
        setUnsettled(false);
        setSettleAttempts(0);
        setRound(next);
      } catch (error) {
        reportError(error, 'SealedGame.start');
        if (!mounted.current) return true;
        if (error instanceof PriorBonusPending) {
          held.current = error.prior;
          setUnsettled(true);
          setSettleAttempts(0);
        } else if (error instanceof BonusRefusal) {
          held.current = null;
          setUnsettled(false);
          setTicket(null);
          // Only the ticket was refused and nothing was charged: the same press goes again.
          if (error.ticketGone && !resend.current) resend.current = request;
          else {
            resend.current = null;
            setRefused(error.message);
            void reread();
          }
          void deal();
        } else if (error instanceof BonusUnreadable && error.final) {
          setUnsettled(true);
          setSaved(true);
        } else {
          setUnsettled(true);
          setSettleAttempts((n) => n + 1);
        }
      } finally {
        busy.current = false;
        if (mounted.current) setStarting(false);
      }
      return true;
    },
    [deal, reread, user?.id]
  );
  const start = useCallback(() => {
    if (!award || !ticket || round || unsettled) return;
    triggerHaptic('medium');
    setRefused(null);
    void send({
      clubId: clubUuid,
      game,
      ...(game === 'crash'
        ? { autoCashoutCents: null }
        : { mode: CHOICE_MODE[game], maxSteps: quote?.ladderCents.length }),
      budget: {
        base: award.base_diamonds,
        doubled: false,
        denomination: null,
        award: {
          id: award.id,
          entryDiamonds: award.entry_diamonds,
          boostMultiplier: award.boost_multiplier as 1 | 2,
        },
      },
      commitId: ticket.id,
      serverSeedHash: ticket.hash,
      seed: randomClientSeed(),
    });
  }, [award, clubUuid, game, quote, round, send, ticket, unsettled]);
  useAutoSettle(unsettled && !saved, settleAttempts, async () =>
    held.current ? send(held.current) : true
  );
  useEffect(() => {
    const again = resend.current;
    if (!again || !ticket || busy.current) return;
    void send({ ...again, commitId: ticket.id, serverSeedHash: ticket.hash }).then(() => {
      resend.current = null;
    });
  }, [send, ticket]);

  // The play-out. Its clock stops while the page is hidden, so nobody comes back
  // to a game that finished without them.
  const speed = getAnimationSpeed();
  const duration = round ? playOutMs(round, STEP_MS * speed) : 0;
  useEffect(() => {
    if (!round || ended) return;
    let frame = 0;
    let from = performance.now();
    let played = 0;
    const visibility = () => {
      if (document.hidden) played += performance.now() - from;
      from = performance.now();
    };
    const tick = () => {
      if (!document.hidden) {
        const now = Math.min(duration, played + performance.now() - from);
        setElapsed(now);
        if (now >= duration) {
          setEnded(true);
          return;
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [duration, ended, round]);
  // The scene says when its ending has been seen. One that cannot draw still ends.
  useEffect(() => {
    if (!ended || revealed) return;
    const timer = setTimeout(() => setRevealed(true), 6000);
    return () => clearTimeout(timer);
  }, [ended, revealed]);

  const closed = quote?.closed ?? null;
  const cannotPlay = !round && !starting && !unsettled && (closed !== null || refused !== null);
  const release = useRef<() => void>(() => {});
  const heal = useSelfHeal(
    `${game}:${clubId}`,
    round ? 0 : Math.max(ticketFailures, settleAttempts, saved ? HEAL_RELOAD_AFTER : 0),
    () => release.current()
  );
  const holding = mustPlayHold({
    inFlight: starting || unsettled || (round !== null && !revealed),
    owed: !revealed,
    cannotPlay,
    unreachable: heal.unreachable,
  });
  // The line asks for the one press. Once it is made the game is playing itself,
  // so a held exit has nothing to ask for and the promise stays on screen.
  const pressed = round !== null || starting || unsettled;
  release.current = useLiveBonusGuard(holding, () => {
    if (!pressed) setNotice(PLAY_TO_CONTINUE);
  });
  const awardId = award?.id;
  useEffect(() => {
    if (!awardId) return;
    if (cannotPlay || heal.unreachable) markAwardUnplayable(awardId);
    else clearAwardUnplayable(awardId);
  }, [awardId, cannotPlay, heal.unreachable]);
  // A game that is closed, or that the server would not start, opens by itself.
  useStandingRefresh(cannotPlay, () => {
    setRefused(null);
    void reread();
  });

  const [stage, width] = useMeasuredWidth<HTMLDivElement>(300);
  const budget = useSceneBudget();
  const boost = award?.boost_multiplier === 2 ? 2 : 1;
  const title = diamondGameTitle(game, boost);
  const ladder = quote?.ladderCents ?? [];
  const ceilingCents = quote?.ceilingCents ?? round?.capCents ?? 0;
  const steps =
    round && round.game !== 'crash'
      ? Math.min(
          round.picked.length,
          ended ? round.picked.length : Math.floor(elapsed / (STEP_MS * speed))
        )
      : 0;
  const liveCents = round
    ? Math.min(round.stopCents, Math.floor(100 * Math.exp((round.growthK * elapsed) / 1000)))
    : 100;
  // The donkey is on a street when the scene says so; a gem is open when it is dealt.
  const shown = game === 'mines' ? steps : landed;
  const now = !round
    ? null
    : revealed
      ? round.payoutChips
      : game === 'crash'
        ? Math.max(quote?.guaranteeChips ?? 0, (round.stakeChips * liveCents) / 100)
        : shown
          ? round.prizes[shown - 1]
          : null;
  const phase = !round ? 'idle' : ended ? 'cashed' : 'open';
  const standing = heal.unreachable
    ? { tone: 'paused' as const, title, detail: UNREACHABLE_DETAIL }
    : heal.resuming || saved
      ? { tone: 'resuming' as const, title: RESUMING_TITLE, detail: RESUMING_DETAIL }
      : cannotPlay
        ? {
            tone: 'paused' as const,
            title:
              refused ??
              (closed === 'break'
                ? 'The Platform Is In Its Maintenance Break'
                : `${title} Is Paused`),
            detail: SAVED_DETAIL,
          }
        : null;
  const copy = COPY[game];
  return (
    <div
      className={`${styles.page} ${styles.fullscreenPage} ${game === 'crash' ? '' : styles.choicePage}`}
      data-sealed-game={game}
      data-choice-game={game === 'crash' ? undefined : game}
      data-flight-cabinet={game === 'crash' ? '' : undefined}
    >
      {!holding && (
        <button
          type="button"
          className={styles.back}
          onClick={() => navigate(`/clubs/${clubId}/diamond-games`)}
        >
          ‹ Diamond Spins
        </button>
      )}
      <GameConsole
        game={game}
        title={title}
        titleId="sealed-game-title"
        collapseSetup
        pill={round && !revealed ? copy.playing : revealed ? 'Paid' : ''}
        help={
          <PageHelp
            title={title}
            summary={copy.summary}
            steps={[
              {
                title: 'Your Numbers',
                body: quote
                  ? `This Game Pays From ${gameChips(quote.guaranteeChips)} Chips Up To ${ceilingLabel(quote.ceilingCents)} Your Entry.`
                  : 'Your Prize Is Shown As The Game Plays.',
                target: '[data-game-console] dl',
              },
              {
                title: 'Play',
                body: 'One Press Starts The Game And It Plays To Its Prize By Itself.',
                target: '[data-game-actions]',
              },
            ]}
          >
            <p className="sc-copy">
              The Game Is Sealed Before You Press Start And Checked By The Server. Nothing You Or
              The Club Do Afterwards Changes It.
            </p>
          </PageHelp>
        }
        bays={[
          {
            label: 'Entry',
            value: `${(quote?.stakeDiamonds ?? Math.round((round?.stakeChips ?? 0) * 100)).toLocaleString()} Diamonds`,
          },
          {
            label: 'Pays At Least',
            value: quote ? `${gameChips(quote.guaranteeChips)} Chips` : '1.5x',
            ink: 'silver',
          },
          {
            label: 'Top Prize',
            value: quote ? ceilingLabel(quote.ceilingCents) : 'Paid',
            ink: 'blue',
          },
          {
            label: revealed ? 'Paid Chips' : 'Prize Chips',
            value: now === null ? 'Ready' : gameChips(now),
            ink: now === null ? 'muted' : 'white',
          },
          // Where the game stands, on the face that held Book The Win. A sealed game has
          // nothing to book, and an empty lit panel reads as a control that failed to load.
          ...(game === 'crossing'
            ? [
                {
                  label: 'Street',
                  value: `${revealed && round ? round.picked.length : shown} Of ${ladder.length || (round?.prizes.length ?? 0)}`,
                  ink: 'white' as const,
                },
              ]
            : game === 'crash'
              ? [
                  {
                    label: 'Climb',
                    value: round
                      ? `${cutFixed((ended ? round.stopCents : liveCents) / 100, 2)}x`
                      : 'Ready',
                    ink: round ? ('white' as const) : ('muted' as const),
                  },
                ]
              : []),
        ]}
        primary={{
          label: round
            ? copy.playing
            : unsettled || saved
              ? 'Resuming'
              : starting
                ? 'Starting'
                : ticket
                  ? copy.start
                  : 'Getting Ready',
          ink: 'white',
          onClick: start,
          disabled: Boolean(round) || starting || unsettled || !ticket || !award || cannotPlay,
        }}
      >
        {standing && <GameStanding {...standing} />}
        {game === 'crash' ? (
          <div className={`${styles.stage} ${styles.crashStage}`} ref={stage}>
            <div className={styles.board}>
              <CrashCurve
                phase={phase}
                onLaunch={!round && ticket && !cannotPlay && !starting ? start : undefined}
                growthK={round?.growthK ?? quote?.growthK ?? 0.05}
                capCents={round?.capCents ?? quote?.ceilingCents ?? 2000}
                startedAtLocalMs={null}
                replayElapsedMs={elapsed}
                finalCents={ended && round ? round.stopCents : null}
                cashoutCents={ended && round ? round.stopCents : null}
                crashCents={ended && round ? round.stopCents : null}
                autoCashoutCents={null}
                playOut
                onSettled={() => {
                  if (ended) setRevealed(true);
                }}
                width={width}
                height={Math.min(
                  Math.max(310, Math.min(620, Math.round(width * 0.64))),
                  budget === null ? Infinity : Math.max(200, budget)
                )}
              />
            </div>
          </div>
        ) : (
          <ChoiceScene
            game={game}
            roundId={round?.id}
            phase={phase}
            picked={round ? round.picked.slice(0, steps) : []}
            mines={ended && round ? round.mines : null}
            roadEnd={null}
            busy
            playOut
            onPick={() => undefined}
            // The scene names the street it has just landed on, at the moment its own caption
            // does. Waiting for it to settle left the dashboard streets behind on a slow
            // phone, where the next street starts before the camera has stopped.
            onMoment={(_, street) => setLanded(street)}
            onSettled={() => {
              setLanded(steps);
              if (ended) setRevealed(true);
            }}
            ladder={game === 'crossing' && ladder.length ? ladder : undefined}
            prizes={
              round?.prizes ?? ladder.map((c) => ((quote?.stakeDiamonds ?? 0) / 100) * (c / 100))
            }
            betChips={round?.stakeChips ?? (quote?.stakeDiamonds ?? 0) / 100}
            floorChips={quote?.guaranteeChips ?? null}
            payoutChips={ended && round ? round.payoutChips : undefined}
          />
        )}
        <div className={styles.readout} role="status" aria-live="polite">
          {notice && holding && !pressed ? (
            <span className="sc-copy">{notice}</span>
          ) : (
            <>
              {ceilingCents ? (
                <span className="sc-copy" data-sealed-promise="">
                  {`Pays 1.5x Up To ${ceilingLabel(ceilingCents)}`}
                </span>
              ) : null}
              <span className="sr-only">
                {!round
                  ? null
                  : revealed
                    ? `${gameChips(round.payoutChips)} Chips Paid`
                    : copy.playing}
              </span>
            </>
          )}
        </div>
      </GameConsole>
      {round && revealed && (
        <BonusCompletion
          key={round.id}
          clubId={clubId}
          clubUuid={clubUuid}
          awardId={round.awardId}
          chips={round.payoutChips}
          stakeChips={round.stakeChips}
          game={game}
          figure={game === 'crash' ? round.stopCents / 100 : round.picked.length}
          cap={game === 'crash' ? round.capCents / 100 : null}
          silent={round.payoutChips < round.stakeChips * 5}
          playOut
          detail={
            game === 'crash'
              ? `Your Flight Stopped At ${cutFixed(round.stopCents / 100, 2)}x.`
              : game === 'crossing'
                ? `Your Donkey Reached Street ${round.picked.length}.`
                : `${round.picked.length === 1 ? 'One Gem' : `${round.picked.length} Gems`} Opened.`
          }
        />
      )}
    </div>
  );
}
