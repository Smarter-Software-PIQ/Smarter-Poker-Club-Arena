import React, { useLayoutEffect, useRef, useState } from 'react';
import SeatSlot, { type Card } from '../../../src/components/table/SeatSlot';
import CommunityCards from '../../../src/components/table/CommunityCards';
import DealerButton from '../../../src/components/table/DealerButton';
import { seatLayoutFor } from '../../../src/lib/tableSeatGeometry';
import {
  boardCardWidthPx,
  tabledCardWidthPx,
  fitTableSeats,
  headsUpRailTable,
  tournamentPortraitSideLanes,
  portraitTableTransform,
  portraitBoardWidthOfFeltPct,
  seatPodPx,
  betChipOffsetPx,
  chipCollectOffsetPx,
  scalerLayoutLeftPx,
  seatLayer,
} from '../../../src/components/table/tableGeometry';
import type { UseDesktopTableFitResult } from '../../../src/hooks/useDesktopTableFit';
import { useProtectedCardLayout } from '../../../src/hooks/useProtectedCardLayout';
import BadBeatJackpot from '../../../src/components/table/BadBeatJackpot';
import ActionPanel from '../../../src/components/table/ActionPanel';
import { WaitlistCallToAction } from '../../../src/components/table/WaitlistCallToAction';
import PreActionBar from '../../../src/components/table/PreActionBar';
import PotDisplay from '../../../src/components/table/PotDisplay';
import HeroVpipTracker from '../../../src/components/table/HeroVpipTracker';
import PreviousHandCard from '../../../src/components/table/PreviousHandCard';
import LogThisHandControl from '../../../src/components/handdetail/LogThisHandControl';
import TableHUD from '../../../src/components/table/TableHUD';
import TimebankCounter from '../../../src/components/table/TimebankCounter';
import RabbitHunt from '../../../src/components/table/RabbitHunt';
import lobbyArt from '../../../src/assets/lobby-button.webp';
import brandLogo from '../../../src/assets/smarter-poker-letter-logo.png';
import skin from '../../../src/assets/tables/skin_carbon_red.png';
export function Review({
  tournamentDock,
  tournamentDockCollapsed,
  pageRootRef,
  desktopFit,
  chipDisplay,
}: {
  tournamentDock?: React.ReactNode;
  tournamentDockCollapsed?: boolean;
  pageRootRef?: React.RefObject<HTMLDivElement | null>;
  desktopFit?: UseDesktopTableFitResult;
  /** The live chips / BB switch, wired the way TablePage wires it. */
  chipDisplay?: {
    showBB: boolean;
    handlers: React.HTMLAttributes<HTMLElement>;
    toggle: () => void;
  };
} = {}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 300, h: 650 });
  // Rendered behind another tab the table has no place. Keep the last one, as
  // TablePage does (measuredScalerLeft).
  const lastLeft = useRef<number | undefined>(undefined);
  const shownLeft = (scaler: HTMLElement | null) => {
    const box = scaler?.getBoundingClientRect();
    if (box?.width) lastLeft.current = box.left;
    return lastLeft.current;
  };
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [handRevision, setHandRevision] = useState(0);
  const [activeSeat, setActiveSeat] = useState(
    Number(document.documentElement.dataset.activeSeat ?? -1)
  );
  useLayoutEffect(() => {
    const advance = () => setLayoutRevision((revision) => revision + 1);
    const nextHand = () => setHandRevision((revision) => revision + 1);
    const focus = (event: Event) => {
      setActiveSeat((event as CustomEvent<number>).detail);
      advance();
    };
    document.addEventListener('fixture-runout', advance);
    document.addEventListener('fixture-next-hand', nextHand);
    document.addEventListener('fixture-focus', focus);
    return () => {
      document.removeEventListener('fixture-runout', advance);
      document.removeEventListener('fixture-next-hand', nextHand);
      document.removeEventListener('fixture-focus', focus);
    };
  }, []);
  const [armed, setArmed] = useState<'fold' | 'check' | 'call' | 'callAny' | null>(null);
  const action = document.documentElement.dataset.action || 'preflop';
  const runs = Number(document.documentElement.dataset.runs);
  const bomb = document.documentElement.dataset.bomb;
  const runWinner = document.documentElement.dataset.runWinner;
  const secondBoard = document.documentElement.dataset.secondBoard;
  const spectator = document.documentElement.dataset.spectator === 'true';
  const tournament = document.documentElement.dataset.tournament === 'true';
  const dockCollapsed =
    tournamentDockCollapsed ??
    (document.documentElement.dataset.tournamentDockCollapsed === undefined
      ? undefined
      : document.documentElement.dataset.tournamentDockCollapsed === 'true');
  const heroCards = Number(document.documentElement.dataset.cards || 4);
  const n = Number(
    document.documentElement.dataset.seats || new URLSearchParams(location.search).get('seats') || 9
  );
  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => {
      // A hidden tab has no size; TablePage keeps the last one too.
      if (e.contentRect.width > 0 && e.contentRect.height > 0)
        setSize({ w: e.contentRect.width, h: e.contentRect.height });
    });
    ro.observe(ref.current!);
    return () => ro.disconnect();
  }, []);
  useProtectedCardLayout(
    ref,
    JSON.stringify([size, layoutRevision]),
    `fixture:${4283505 + handRevision}`
  );
  const jackpot = document.documentElement.dataset.jackpot || 'mini';
  const revealed = document.documentElement.dataset.revealed !== 'false';
  // A tabled PLO6 hand at every seat (Dan 2026-10-22: a player could not see
  // the PLO6 hand he lost to).
  const villainCards = Number(document.documentElement.dataset.villainCards || 2);
  const villainHand = (
    villainCards > 2
      ? [
          { rank: 'A', suit: 'hearts' },
          { rank: 'A', suit: 'diamonds' },
          { rank: 'Q', suit: 'clubs' },
          { rank: 'J', suit: 'hearts' },
          { rank: '9', suit: 'diamonds' },
          { rank: '8', suit: 'clubs' },
        ].slice(0, villainCards)
      : [
          { rank: 'K', suit: 'spades' },
          { rank: '4', suit: 'spades' },
        ]
  ) as Card[];
  const viewportW = desktopFit?.viewportWidth ?? innerWidth;
  const viewportH = desktopFit?.viewportHeight ?? innerHeight;
  const width = desktopFit?.fit.active ? desktopFit.fit.stageWidthPx : viewportW;
  const portraitViewport = !desktopFit?.fit.active && viewportH > viewportW;
  const portraitPhone = width <= 480 && portraitViewport;
  const outboardTournamentSideLanes = tournamentPortraitSideLanes({
    tournament,
    seated: !spectator,
    expanded: dockCollapsed !== true,
    seats: n,
    viewportWidth: width,
    portraitViewport,
    canvas: size,
  });
  const markerSize = {
    ...size,
    railBets: portraitPhone,
    portraitTags: width <= 768 && portraitViewport,
    portraitViewport,
    portraitTaper: spectator ? 0 : undefined,
  };
  const seats = fitTableSeats({
    ring: seatLayoutFor(n),
    isHero: (p) => p.y === 100,
    canvas: size,
    stageWidthPx: width,
    canvasLeftPx: desktopFit?.fit.active ? scalerLayoutLeftPx(ref.current) : shownLeft(ref.current),
    portraitViewport,
    desktopRail: Boolean(desktopFit?.fit.eligible),
    heroSeated: !spectator,
    landscape: false,
    tournament: Boolean(tournament),
    outboardSideLanes: outboardTournamentSideLanes,
    portraitTaper: spectator ? 0 : undefined,
    headsUpRail: headsUpRailTable({
      shortMatch: document.documentElement.dataset.shortMatch === 'true',
      seats: n,
      viewportWidth: viewportW,
      landscape: false,
    }),
  });
  /* data-wagers='{"7":{"bet":21760,"stack":0,"action":"all_in"}}' describes chairs one by one: the
   chips in front, the stack behind and the action. A chair it does not name has bet nothing. The
   page is re-read on every render, so a test can move a hand along with `fixture-runout`. */
  const wagers = document.documentElement.dataset.wagers
    ? (JSON.parse(document.documentElement.dataset.wagers) as Record<
        string,
        { bet?: number; stack?: number; action?: 'all_in' | 'raise' | 'call' | 'bet' | 'fold' }
      >)
    : null;
  /* data-board="none" is a hand before the flop: the board's lane is reserved, no card is in it. */
  const boardless = document.documentElement.dataset.board === 'none';
  /* data-rabbit="3" is a hand folded on the flop whose Rabbit Hunt run-out is on the board. */
  const rabbit = document.documentElement.dataset.rabbit;
  const cards = [
    { rank: 'K', suit: 'spades' },
    { rank: '4', suit: 'spades' },
    { rank: '6', suit: 'clubs' },
    { rank: '6', suit: 'spades' },
    { rank: 'J', suit: 'hearts' },
  ] as Card[];
  return (
    <div className="multi-table-page">
      <div className="multi-table-page__tab-bar-wrapper">
        <div className="table-tab-bar">
          <button className="table-tab-bar__tab table-tab-bar__tab--active">
            {heroCards > 2 ? `PLO${heroCards}` : 'NLH'} 1/2
          </button>
        </div>
        <button className="mtp-lobby-btn" aria-label="Open Must Move Lobby">
          <img className="mtp-lobby-btn__img" src={lobbyArt} alt="" draggable={false} />
        </button>
      </div>
      {spectator && document.documentElement.dataset.follow === 'true' && (
        <div className="mtp-player-follow" role="status">
          <span>Following KingFish</span>
          <button>Stop Following</button>
        </div>
      )}
      <div
        className="multi-table-page__container"
        style={{
          transform: document.documentElement.dataset.swipe === 'true' ? 'translateX(0px)' : 'none',
        }}
      >
        <div className="multi-table-page__table-slot multi-table-page__table-slot--active">
          <div
            ref={pageRootRef}
            {...chipDisplay?.handlers}
            className={`${
              tournament
                ? 'table-page table-page--embedded table-page--tournament'
                : 'table-page table-page--embedded'
            }${document.documentElement.dataset.showdownWinner ? ' table-page--winner-flash' : ''}${document.documentElement.dataset.shortMatch === 'true' ? ' table-page--short-match' : ''}${desktopFit?.fit.eligible ? ' table-page--desktop-ui' : ''}${desktopFit?.fit.active ? ` ${desktopFit.fit.stageClass}` : ''}`}
            data-seats={n}
            data-felt-theme={document.documentElement.dataset.feltTheme}
            data-hole-card-count={heroCards}
            data-kill-enabled={
              document.documentElement.dataset.killEnabled === 'true' ? 'true' : 'false'
            }
            data-boards={runs || (secondBoard ? 2 : undefined)}
            data-hero={spectator ? 'false' : 'true'}
            data-hero-action={
              action === 'none' ? 'none' : action === 'active' ? 'active' : 'waiting'
            }
            data-tdock={
              document.documentElement.dataset.tdock ||
              (tournament && dockCollapsed !== undefined
                ? dockCollapsed
                  ? 'collapsed'
                  : 'expanded'
                : undefined)
            }
            data-bbj-mini={jackpot === 'mini' ? '1' : '0'}
            data-tournament-side-lanes={outboardTournamentSideLanes ? 'true' : undefined}
            style={{ background: '#080808' }}
          >
            <div
              className={
                desktopFit?.fit.active
                  ? 'table-page__stage table-page__stage--active'
                  : 'table-page__stage'
              }
              style={desktopFit?.stageStyle}
            >
              <button className="chat-collapsed">
                <img
                  className="chat-collapsed__icon-img"
                  src="https://kuklfnapbkmacvwxktbh.supabase.co/storage/v1/object/public/assets/buttons/black/icon-chat.webp"
                />
              </button>
              <TableHUD
                bottomLeft={
                  <div className="hud-ul-column hud-bl-row">
                    {document.documentElement.dataset.tag === 'true' ? (
                      <div className="hud-bl-stack">
                        <LogThisHandControl
                          variant="hud"
                          handId="00000000-0000-4000-8000-0000000000aa"
                          accountId="00000000-0000-4000-8000-0000000000bb"
                        />
                        <PreviousHandCard handNumber={4283504} />
                      </div>
                    ) : (
                      <PreviousHandCard handNumber={4283504} />
                    )}
                    {revealed ? (
                      <RabbitHunt
                        isAvailable
                        cardsAvailable={2}
                        userId={null}
                        onReveal={async () => ({
                          success: false,
                          error: 'Fixture Does Not Charge',
                        })}
                      />
                    ) : (
                      <TimebankCounter count={4} />
                    )}
                  </div>
                }
              />
              {jackpot !== 'none' && (
                <BadBeatJackpot
                  amount={33073}
                  miniAmount={jackpot === 'mini' ? 425 : null}
                  qualifyingHand="Quads"
                />
              )}
              <div className="table-container">
                <div
                  className="table-scaler"
                  ref={ref}
                  style={
                    {
                      '--table-w': `${size.w}px`,
                      '--table-h': `${size.h}px`,
                      '--sp-tabled-card-w': `${tabledCardWidthPx(size.w, width, portraitPhone && !spectator, n, portraitViewport)}px`,
                      '--sp-board-card-w': `${boardCardWidthPx(size.w, width, portraitPhone && !spectator)}px`,
                      '--sp-taper-board-width': `${portraitBoardWidthOfFeltPct(spectator ? 0 : undefined)}%`,
                      '--sp-table-taper': portraitPhone
                        ? portraitTableTransform({
                            ...size,
                            portraitTaper: spectator ? 0 : undefined,
                          })
                        : 'none',
                    } as any
                  }
                >
                  <img className="table-art" src={skin} />
                  <div className="table-surface">
                    <div className="community-area">
                      {(runs && !bomb) || secondBoard === 'runs' ? (
                        Array.from({ length: runs || 2 }, (_, boardIndex) => (
                          <div key={boardIndex} className="community-area__run">
                            <div className="community-area__run-header">
                              <span className="community-area__run-badge">
                                RUN {boardIndex + 1}
                              </span>
                              {runWinner && (
                                <>
                                  <span className="community-area__run-winner">{runWinner}</span>
                                  <span className="community-area__run-equity">50% (225)</span>
                                </>
                              )}
                            </div>
                            <CommunityCards
                              winningHandName={runWinner ? 'Two Pair' : undefined}
                              cards={cards}
                              stage="river"
                              playSounds={false}
                              boardIndex={boardIndex}
                            />
                          </div>
                        ))
                      ) : (
                        <>
                          <CommunityCards
                            cards={boardless ? [] : cards.slice(0, rabbit ? Number(rabbit) : 5)}
                            rabbitCards={rabbit ? cards.slice(Number(rabbit)) : undefined}
                            winningHandDescription={
                              !bomb && document.documentElement.dataset.showdownWinner
                                ? 'Aces And Kings'
                                : undefined
                            }
                            winningPlayerLabel={
                              bomb ? undefined : document.documentElement.dataset.showdownWinner
                            }
                            winningHandName={
                              document.documentElement.dataset.showdownWinner
                                ? bomb
                                  ? 'OldChad • Straight'
                                  : 'Two Pair'
                                : undefined
                            }
                            stage={
                              boardless || rabbit === '0' ? 'preflop' : rabbit ? 'flop' : 'river'
                            }
                            playSounds={false}
                          />
                          {Array.from(
                            { length: bomb ? runs - 1 : secondBoard ? 1 : 0 },
                            (_, index) => (
                              <div
                                key={index}
                                className={
                                  index
                                    ? 'community-area__board2 community-area__board3'
                                    : 'community-area__board2'
                                }
                              >
                                <CommunityCards
                                  cards={cards}
                                  stage="river"
                                  playSounds={false}
                                  winningHandName={bomb ? 'OldChad • Straight' : undefined}
                                  boardIndex={index + 1}
                                />
                              </div>
                            )
                          )}
                        </>
                      )}
                    </div>
                    <div className="table-brand">
                      <img className="table-brand__logo" src={brandLogo} />
                      <div className="table-brand__meta">
                        <span className="table-brand__line table-brand__line--identity">
                          <span className="table-brand__club">
                            <span className="table-brand__club-name">Shark Club</span>{' '}
                            <span className="table-brand__union">· Midway Union</span>
                          </span>
                        </span>
                        <span className="table-brand__line table-brand__line--level">
                          <span className="table-brand__game">
                            Classic {heroCards > 2 ? `PLO${heroCards}` : 'NLH'} 1/2 + BB Ante
                          </span>
                        </span>
                        <span className="table-brand__line table-brand__line--hand">
                          Hand #4283505
                        </span>
                        <span className="table-brand__line table-brand__line--bomb">
                          Bomb Pot In 8:51
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="pot-area">
                    {chipDisplay ? (
                      <PotDisplay
                        mainPot={82.01}
                        sidePots={[{ id: 'side', amount: 40, eligiblePlayers: ['a', 'b'] }]}
                        bigBlind={2}
                        displayMode={chipDisplay.showBB ? 'bb' : 'chips'}
                        onToggleDisplayMode={chipDisplay.toggle}
                      />
                    ) : (
                      <PotDisplay
                        mainPot={Number(document.documentElement.dataset.potAmount ?? 82.01)}
                        streetBets={Number(document.documentElement.dataset.streetBets ?? 0)}
                        bigBlind={2}
                      />
                    )}
                  </div>
                  {seats.map((p, i) => {
                    const pod = seatPodPx(width, i === 0, size.w, {
                      seats: n,
                      canvasHeightPx: size.h,
                      tournament,
                      portraitViewport,
                    });
                    const bet = betChipOffsetPx(p, markerSize, pod);
                    const collect = chipCollectOffsetPx(p, markerSize, pod);
                    return (
                      <div
                        key={i}
                        className={`seat-wrapper${i === activeSeat ? ' seat-wrapper--spot' : ''}${i === 0 ? ' seat-wrapper--hero' : ''}${p.y < 20 && !tournament ? ' seat-wrapper--top' : ''}${p.y < 20 ? ' seat-wrapper--cap' : ''}`}
                        style={
                          {
                            left: `${p.x}%`,
                            top: `${p.y}%`,
                            '--seat-layer': seatLayer(p.y),
                            '--bet-offset-x': `${bet.x}px`,
                            '--bet-offset-y': `${bet.y}px`,
                            '--collect-dx': `${collect.x}px`,
                            '--collect-dy': `${collect.y}px`,
                          } as any
                        }
                      >
                        <SeatSlot
                          seatNumber={i + 1}
                          player={
                            (document.documentElement.dataset.emptyBottom === 'true' && i === 0) ||
                            (Boolean(document.documentElement.dataset.occupiedSeats) &&
                              !document.documentElement.dataset.occupiedSeats
                                .split(',')
                                .includes(String(i)))
                              ? null
                              : {
                                  id: `p${i}`,
                                  name: (document.documentElement.dataset.names?.split(',') ?? [
                                    'KingFish',
                                    'draw888',
                                    'YoungDan',
                                    'LOUAce',
                                    'CHIMania',
                                    'Big Blind',
                                    'slc_elena',
                                    'TonySr',
                                    'Burls',
                                  ])[i],
                                  /* data-hero-avatar gives the bottom chair an
                                   arbitrary portrait URL, so a measurement can
                                   put a photo hero (object-fit: cover, no bust
                                   art) beside character-art opponents - the
                                   combination a real human player sees. Absent,
                                   every chair keeps the character art the other
                                   scenes already use. */
                                  avatar: document.documentElement.dataset.avatarNames
                                    ? `https://smarter.poker/avatars/table/${document.documentElement.dataset.avatarNames.split(',')[i % document.documentElement.dataset.avatarNames.split(',').length]}`
                                    : i > 0 && document.documentElement.dataset.villainAvatar
                                      ? document.documentElement.dataset.villainAvatar
                                      : i === 0 && document.documentElement.dataset.heroAvatar
                                        ? document.documentElement.dataset.heroAvatar
                                        : `https://smarter.poker/avatars/table/${document.documentElement.dataset.avatarMix === 'true' ? (i % 2 ? 'vip_aztec_warrior@2x.webp' : 'vip_wolf@2x.webp') : document.documentElement.dataset.avatar || 'vip_wolf@2x.webp'}`,
                                  stack:
                                    wagers?.[i]?.stack ??
                                    (document.documentElement.dataset.allIn === 'true' &&
                                    i % 3 === 0
                                      ? 0
                                      : document.documentElement.dataset.stack
                                        ? Number(document.documentElement.dataset.stack)
                                        : 93.23),
                                  status:
                                    wagers?.[i]?.action === 'all_in' ||
                                    (document.documentElement.dataset.allIn === 'true' &&
                                      i % 3 === 0)
                                      ? 'all_in'
                                      : wagers?.[i]?.action === 'fold'
                                        ? 'folded'
                                        : 'active',
                                  holeCards:
                                    i === 0
                                      ? [...cards, { rank: '10', suit: 'diamonds' }].slice(
                                          0,
                                          heroCards
                                        )
                                      : villainHand,
                                  showCards:
                                    (i === 0 && !spectator) ||
                                    (revealed &&
                                      // A PLO6 showdown tables three opponents' hands, as an
                                      // all-in hand does, spread round the ring.
                                      (document.documentElement.dataset.showAll === 'true' ||
                                        villainCards <= 2 ||
                                        [1, Math.floor(n / 2), n - 1].includes(i))),
                                  isHero: i === 0 && !spectator,
                                }
                          }
                          position={i === 1 ? 'SB' : null}
                          isActive={i === activeSeat}
                          isWinner={document.documentElement.dataset.winnerSeat === String(i + 1)}
                          winningHandName="Two Pair"
                          handStrength={
                            i === 0 ? document.documentElement.dataset.handStrength : undefined
                          }
                          lastAction={
                            wagers
                              ? (wagers[i]?.action ?? null)
                              : document.documentElement.dataset.actionPills === 'none'
                                ? null
                                : document.documentElement.dataset.actionCaption
                                  ? (document.documentElement.dataset.actionCaption as
                                      | 'check'
                                      | 'fold'
                                      | 'raise')
                                  : (document.documentElement.dataset.folded || '')
                                        .split(',')
                                        .filter(Boolean)
                                        .map(Number)
                                        .includes(i)
                                    ? 'fold'
                                    : document.documentElement.dataset.actionPills === 'true'
                                      ? 'raise'
                                      : revealed && i % 3 === 0
                                        ? 'all_in'
                                        : 'call'
                          }
                          lastBetAmount={
                            /* data-bets="0,3,5" bets only those chairs; absent, every chair bets. */
                            wagers
                              ? (wagers[i]?.bet ?? 0)
                              : document.documentElement.dataset.bets === undefined ||
                                  document.documentElement.dataset.bets
                                    .split(',')
                                    .map(Number)
                                    .includes(i)
                                ? Number(document.documentElement.dataset.betAmount || 120)
                                : 0
                          }
                          bigBlind={
                            document.documentElement.dataset.bigBlind
                              ? Number(document.documentElement.dataset.bigBlind)
                              : 2
                          }
                          showStackInBB={
                            chipDisplay?.showBB ??
                            document.documentElement.dataset.showStackInBb === 'true'
                          }
                          bountyValue={
                            document.documentElement.dataset.bounty
                              ? Number(document.documentElement.dataset.bounty)
                              : undefined
                          }
                          bountyIsMystery={
                            document.documentElement.dataset.bountyMystery === 'true'
                          }
                        />
                      </div>
                    );
                  })}
                  <HeroVpipTracker
                    tableId="00000000-0000-4000-8000-000000000001"
                    heroSeated={!spectator}
                    isTournament={false}
                    handNumber={4283505}
                    heroPos={{ x: 50, y: 100 }}
                  />
                  <DealerButton
                    dealerVisualIndex={Number(document.documentElement.dataset.dealer ?? 2)}
                    seatPositions={seats}
                    isVisible={true}
                    playSounds={false}
                    tournament={tournament}
                  />
                </div>
              </div>
              <div className="action-panel-wrapper">
                {spectator ? (
                  <div className="spectator-footer-bar">
                    {document.documentElement.dataset.waitlist === 'true' ? (
                      <WaitlistCallToAction
                        onClick={() => undefined}
                        waitingCount={0}
                        position={null}
                      />
                    ) : (
                      <span className="spectator-footer-bar__label">Spectating</span>
                    )}
                  </div>
                ) : action === 'none' ? null : action === 'active' ? (
                  <ActionPanel
                    canFold
                    canCheck
                    canCall={false}
                    canRaise
                    canAllIn
                    callAmount={0}
                    minRaise={4}
                    maxRaise={398}
                    pot={26}
                    bigBlind={2}
                    showStackInBB={chipDisplay?.showBB}
                    effectiveStack={chipDisplay ? 184.5 : null}
                    onAction={(action, amount) => {
                      document.documentElement.dataset.sent = `${action} ${amount ?? ''}`;
                    }}
                    isMyTurn
                  />
                ) : (
                  <PreActionBar
                    canCheck={action !== 'facing-bet'}
                    currentBet={action === 'facing-bet' ? 20 : 0}
                    isMyTurn={false}
                    preAction={armed}
                    onPreActionChange={setArmed}
                  />
                )}
              </div>
              {tournamentDock}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
