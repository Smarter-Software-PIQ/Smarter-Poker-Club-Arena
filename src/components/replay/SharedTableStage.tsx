import { fitWinningBoards } from '../table/boardClearance';
import { clearSeatWagers } from '../table/wagerClearance';
import { settleTable } from '../table/wagerSettlement';
import { RecordedChips } from './RecordedChips';
import { RecordedDeal } from './RecordedDeal';
import { TableScene } from '../table/TableScene';
import { seatPaintProps } from '../../lib/sharedSeatPresentation';
import { useRecordedSeats } from './useRecordedSeats';
import { SharedThrowLayer } from './SharedThrowLayer';
import { TableAnimationClock } from '../table/tableAnimationClock';
import { getAnimationSpeed } from '../../utils/animationSpeed';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { ReplayModel, ReplayVerb } from '../../utils/handReplay';
import type { ReplayFrame } from '../../utils/replayFrames';
import type { FrameMotion } from '../../utils/replayMotion';
import { madeLabelFor, runWinnerLabel } from '../../utils/replayLabels';
import { rotateSeatsForHero, seatLayoutFor, seatPixelMap } from '../../lib/tableSeatGeometry';
import { resolveBackgroundLayers, resolveSkin } from '../../lib/tableTheme';
import { publicReplayAvatar } from '../../lib/publicReplayAvatar';
import { isAnonymousSeatName } from '../../lib/anonymousHand';
import type { SharedTableAppearance } from '../../lib/sharedTableAppearance';
import { useDeckStyle, type DeckStyle } from '../../hooks/useDeckStyle';
import { fitRecordedTableLayout, phoneReplayGeometry } from '../../lib/sharedTableGeometry';
import SeatSlot, { type LastAction, type PositionBadge } from '../table/SeatSlot';
import PotDisplay from '../table/PotDisplay';
import TableFelt from '../table/TableFelt';
import DealerButton from '../table/DealerButton';
import { FaceDeckContext } from '../table/faceDeckContext';
import { normalizeCardBack } from '../table/CardImage';
import CommunityCards from '../table/CommunityCards';
import {
  betChipOffsetPx,
  boardCardWidthPx,
  chipCollectOffsetPx,
  fitTableSeats,
  seatPodPx,
  tabledCardWidthPx,
  POT_ANCHOR_PCT,
  PORTRAIT_CARD_LANE_MAX_VIEWPORT_PX,
  seatLayer,
} from '../table/tableGeometry';
import logo from '../../assets/smarter-poker-letter-logo.png';
import '../../styles/table-design-tokens.css';
import '../../pages/TablePage.css';
import '../table/TableVisualHotfix.css';
import './HandReplay.css';
import './SharedTableStage.css';

function seatAction(verb?: ReplayVerb): LastAction {
  switch (verb) {
    case 'fold':
    case 'check':
    case 'call':
    case 'bet':
    case 'raise':
    case 'all_in':
    case 'discard':
      return verb;
    default:
      return null;
  }
}

export function resolveReplayDeckStyle(
  viewerDeckStyle: DeckStyle,
  appearance?: Pick<SharedTableAppearance, 'colorBlind' | 'fourColor'> | null
): DeckStyle {
  return viewerDeckStyle === 'colorblind'
    ? 'colorblind'
    : appearance?.colorBlind
      ? 'colorblind'
      : appearance?.fourColor === false
        ? '2color'
        : appearance
          ? '4color'
          : viewerDeckStyle;
}

export default function SharedTableStage({
  model,
  frame,
  motion,
  heroId,
  privateOwnerTag,
  inspectAllCards = false,
  playing,
  rate,
  offset,
  appearance,
  showStackInBB = appearance?.showStackInBB,
  holeCount,
}: {
  model: ReplayModel;
  frame: ReplayFrame;
  motion: FrameMotion;
  heroId: string | null;
  privateOwnerTag: string;
  inspectAllCards?: boolean;
  appearance: SharedTableAppearance | null;
  /** The watcher's own chips / BB choice; the recorded table's when absent. */
  showStackInBB?: boolean;
  playing: boolean;
  rate: number;
  offset: number;
  holeCount: number;
}) {
  const [profiles, setProfiles] = useState<{
    model: ReplayModel;
    avatars: Map<string, string>;
  } | null>(null);
  useEffect(() => {
    if (appearance) return;
    const controller = new AbortController();
    /* A seat name is not a username. An anonymous table's seats are `Player
       <seat>`, on the model and on every link shared from it, and looking
       that up as a public profile would put a stranger's art on the seat. */
    if (model.anonymousTable) return;
    const names = [
      ...new Set(
        model.players
          .filter((p) => !p.avatarUrl && !isAnonymousSeatName(p.username))
          .map((p) => p.username)
      ),
    ].slice(0, 10);
    if (!names.length) return;
    void Promise.all(
      names.map(
        async (name) =>
          [name, await publicReplayAvatar(name, model.playedAt, controller.signal)] as const
      )
    ).then((rows) => {
      if (!controller.signal.aborted)
        setProfiles({
          model,
          avatars: new Map(rows.flatMap(([name, avatar]) => (avatar ? [[name, avatar]] : []))),
        });
    });
    return () => controller.abort();
  }, [appearance, model]);
  const scaler = useRef<HTMLDivElement>(null);
  const [measured, setSize] = useState({
    w: 320,
    h: 520,
    left: 0,
    viewport: 390,
    stageHeight: 650,
  });
  const highestSeat = Math.max(...model.players.map((p) => p.seat));
  const ring = seatLayoutFor(
    Math.max(highestSeat, appearance?.maxPlayers ?? (highestSeat <= 6 ? 6 : 9))
  );
  const recorded = appearance?.geometry;
  const hasRecordedSeats = recorded?.seats.length === ring.length;
  // No usable recording: on a phone, the live phone table's own layout.
  const geometry = hasRecordedSeats
    ? recorded
    : (phoneReplayGeometry(measured.viewport, measured.stageHeight, ring.length) ?? undefined);
  const layout = geometry?.layout;
  const size =
    geometry && layout
      ? { w: geometry.width, h: geometry.height, left: layout.x, viewport: layout.viewport }
      : measured;
  const fittedSurface =
    geometry && layout
      ? fitRecordedTableLayout(measured.viewport, measured.stageHeight, geometry)
      : null;
  useLayoutEffect(() => {
    const element = scaler.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const stage = element.parentElement?.getBoundingClientRect();
      if (stage?.width && rect.width && rect.height) {
        const next = {
          w: rect.width,
          h: rect.height,
          left: rect.left - stage.left,
          viewport: stage.width,
          stageHeight: stage.height,
        };
        setSize((prev) =>
          Math.abs(prev.w - next.w) < 0.5 &&
          Math.abs(prev.h - next.h) < 0.5 &&
          Math.abs(prev.left - next.left) < 0.5 &&
          Math.abs(prev.viewport - next.viewport) < 0.5 &&
          Math.abs(prev.stageHeight - next.stageHeight) < 0.5
            ? prev
            : next
        );
      }
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    if (element.parentElement) observer?.observe(element.parentElement);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  // A recorded chair position does not include the rendered wager width.
  useLayoutEffect(() => {
    if (!scaler.current) return;
    const board = scaler.current.closest('[data-boards]') && fitWinningBoards(scaler.current);
    clearSeatWagers(scaler.current);
    settleTable(scaler.current);
    return () => {
      if (board) {
        board
          .closest('.table-page')
          ?.querySelector<HTMLElement>('.pot-area')
          ?.style.removeProperty('translate');
        board.style.removeProperty('scale');
        board.style.removeProperty('translate');
      }
    };
  });
  const animationSpeed =
    appearance?.animationSpeed == null ? undefined : appearance.animationSpeed / rate;
  const readAnimationSpeed = useCallback(
    () => animationSpeed ?? getAnimationSpeed(),
    [animationSpeed]
  );
  const recordedSeats = useRecordedSeats(appearance?.seatPaints, offset, playing, rate);
  const heroSeat = model.players.find((p) => p.userId === heroId)?.seat ?? 0;
  const seats = rotateSeatsForHero(ring, heroSeat);
  const heroVisualIndex = heroSeat > 0 ? seats[heroSeat - 1]?.visualIndex : undefined;
  const isTournament = Boolean(model.tournamentId);
  const viewerDeckStyle = useDeckStyle();
  const deckStyle = resolveReplayDeckStyle(viewerDeckStyle, appearance);
  const button = seats[(model.buttonSeat ?? 0) - 1];
  const portraitViewport = size.h > size.w;
  const pods = ring.map((pos) =>
    seatPodPx(size.viewport, pos.y >= 100 && pos.x === 50, size.w, {
      seats: ring.length,
      canvasHeightPx: size.h,
      tournament: isTournament,
      portraitViewport,
    })
  );
  const markerSize = {
    desktopRail: size.viewport > PORTRAIT_CARD_LANE_MAX_VIEWPORT_PX,
    ...size,
    railBets: size.viewport <= 480 && portraitViewport,
    portraitTags:
      size.viewport <= PORTRAIT_CARD_LANE_MAX_VIEWPORT_PX && window.innerHeight > size.viewport,
    portraitTaper: heroSeat ? undefined : 0,
    portraitViewport,
  };
  const fallbackPositions = fitTableSeats({
    ring,
    isHero: (pos) => pos.y >= 100 && pos.x === 50,
    canvas: size,
    stageWidthPx: size.viewport,
    canvasLeftPx: size.left,
    portraitViewport,
    desktopRail: markerSize.desktopRail,
    heroSeated: true,
    landscape: false,
    tournament: isTournament,
    outboardSideLanes: false,
    portraitTaper: markerSize.portraitTaper,
    headsUpRail: false,
  });
  const hasGeometry = !!geometry;
  const fitted = [...fallbackPositions];
  if (recorded && hasRecordedSeats) {
    seats.forEach(({ visualIndex }, i) => {
      const [x, y] = recorded.seats[i];
      fitted[visualIndex] = { x, y };
    });
  }
  const awardSlot = motion.potTo.length === 1 ? seats[motion.potTo[0] - 1] : null;
  const destination = awardSlot && fitted[awardSlot.visualIndex];
  const boards = [frame.board, ...frame.extraBoards];
  const visibleBoards = boards.filter((board) => board.length > 0).length;
  const streetRows = model.streets.find((street) => street.key === frame.streetKey)?.rows ?? [];
  const rowIndex = frame.row ? streetRows.indexOf(frame.row) : -1;
  const actions = new Map<number, LastAction>();
  for (const row of streetRows.slice(0, rowIndex + 1)) {
    const action = seatAction(row.verb);
    if (action) actions.set(row.seat, action);
  }
  const discardedSeatsByFrame = new Set<number>();
  for (const street of model.streets) {
    if (street.key === frame.streetKey) {
      for (const row of street.rows.slice(0, rowIndex + 1)) {
        if (row.verb === 'discard') discardedSeatsByFrame.add(row.seat);
      }
      break;
    }
    for (const row of street.rows) {
      if (row.verb === 'discard') discardedSeatsByFrame.add(row.seat);
    }
  }
  const actingSeat = streetRows.slice(rowIndex + 1).find((row) => seatAction(row.verb))?.seat;
  const isRecordedPortrait = size.viewport <= 480 && size.h > size.w;
  const boardCardW = boardCardWidthPx(size.w, size.viewport, isRecordedPortrait);
  const tabledCardW = tabledCardWidthPx(
    size.w,
    size.viewport,
    isRecordedPortrait,
    ring.length,
    size.h > size.w
  );
  return (
    <TableAnimationClock.Provider value={readAnimationSpeed}>
      <FaceDeckContext.Provider value={appearance?.faceDeck}>
        <section
          className={`table-page shared-table-stage${isTournament ? ' table-page--tournament' : ''}`}
          aria-label={frame.caption}
          data-button-theme={appearance?.buttonSkin ?? 'classic-white'}
          data-cards-theme={normalizeCardBack(appearance?.cardBack)}
          data-seats={ring.length}
          data-replay-rail={!hasGeometry && markerSize.desktopRail ? 'desktop' : undefined}
          data-boards={visibleBoards > 1 ? visibleBoards : undefined}
          data-hero={!!heroSeat}
          style={
            {
              backgroundImage: resolveBackgroundLayers(appearance?.background),
              '--animation-speed': animationSpeed,
            } as CSSProperties
          }
        >
          <TableScene
            ref={scaler}
            className="shared-table-stage__surface"
            style={
              {
                '--table-w': size.w + 'px',
                '--table-h': size.h + 'px',
                ...(boardCardW > 0 ? { '--sp-board-card-w': boardCardW + 'px' } : {}),
                ...(tabledCardW > 0 ? { '--sp-tabled-card-w': tabledCardW + 'px' } : {}),
                ...(hasGeometry && fittedSurface
                  ? {
                      position: 'absolute',
                      left: fittedSurface.left,
                      top: fittedSurface.top,
                      width: fittedSurface.width,
                      height: fittedSurface.height,
                      maxWidth: 'none',
                      maxHeight: 'none',
                      minWidth: 0,
                      minHeight: 0,
                      margin: 0,
                      aspectRatio: 'auto',
                      transformOrigin: '0 0',
                      transform: `scale(${fittedSurface.scaleX}, ${fittedSurface.scaleY})`,
                    }
                  : hasGeometry
                    ? {
                        aspectRatio: geometry.width + '/' + geometry.height,
                        height: 'auto',
                        width: 'min(80cqw, calc(77cqh * ' + geometry.width / geometry.height + '))',
                        maxWidth: 'none',
                        maxHeight: 'none',
                        margin: 0,
                      }
                    : {}),
              } as CSSProperties &
                Record<
                  '--table-w' | '--table-h' | '--sp-board-card-w' | '--sp-tabled-card-w',
                  string
                >
            }
          >
            <TableFelt src={resolveSkin(appearance?.skin ?? '')}>
              <div className="table-brand">
                <img className="table-brand__logo" src={logo} alt="" draggable={false} />
              </div>
              <div className="community-area shared-table-stage__boards">
                {boards.map((board, index) => (
                  <div
                    key={index}
                    className={
                      boards.length > 1 ? 'community-area__run' : 'shared-table-stage__board'
                    }
                  >
                    {boards.length > 1 && board.length > 0 && (
                      <div className="community-area__run-header">
                        <span className="community-area__run-badge">Run {index + 1}</span>
                        {frame.isShowdown &&
                          (() => {
                            const runWinner = runWinnerLabel(model, index);
                            return runWinner ? (
                              <span className="community-area__run-winner">{runWinner}</span>
                            ) : null;
                          })()}
                      </div>
                    )}
                    <CommunityCards
                      cards={board}
                      stage={
                        frame.isShowdown
                          ? 'showdown'
                          : board.length >= 5
                            ? 'river'
                            : board.length === 4
                              ? 'turn'
                              : board.length >= 3
                                ? 'flop'
                                : 'preflop'
                      }
                      boardIndex={index}
                      runs={boards.length}
                      handId={model.handNumber ?? undefined}
                      deckStyle={deckStyle}
                      cardBack={appearance?.cardBack}
                      playSounds={false}
                    />
                  </div>
                ))}
              </div>
            </TableFelt>
            <div className="pot-area">
              <PotDisplay
                collectTo={
                  destination
                    ? {
                        dx: ((destination.x - POT_ANCHOR_PCT.x) * size.w) / 100,
                        dy: ((destination.y - POT_ANCHOR_PCT.y) * size.h) / 100,
                      }
                    : null
                }
                displayMode={showStackInBB ? 'bb' : 'chips'}
                mainPot={frame.pot}
                bigBlind={model.bigBlind}
                streetBets={Object.values(frame.committed).reduce((sum, bet) => sum + bet, 0)}
              />
            </div>
            {appearance?.throws && (
              <SharedThrowLayer
                throws={appearance.throws}
                positions={seatPixelMap(
                  seats.map((s) => fitted[s.visualIndex]),
                  size
                )}
                playing={playing}
                rate={rate}
                offset={offset}
              />
            )}
            {appearance?.deal && (
              <RecordedDeal
                deal={appearance.deal}
                playing={playing}
                offset={offset}
                rate={rate}
                cardBack={appearance.cardBack}
              />
            )}
            {button && (
              <DealerButton
                dealerVisualIndex={button.visualIndex}
                seatPositions={fitted}
                scalerSize={markerSize}
                stageWidth={size.viewport}
                heroVisualIndex={heroVisualIndex}
                tournament={isTournament}
                isVisible
                playSounds={false}
              />
            )}
            {model.players.map((p) => {
              const index = seats[p.seat - 1]?.visualIndex;
              const spot = fitted[index];
              if (!spot) return null;
              const avatar =
                p.avatarUrl ??
                (profiles?.model === model ? profiles.avatars.get(p.username) : undefined);
              const recorded = recordedSeats[p.seat]
                ? seatPaintProps(recordedSeats[p.seat])
                : undefined;
              const own = p.userId === heroId;
              const revealed = frame.revealed.includes(p.seat);
              const knownCards = inspectAllCards || own ? (p.hole ?? p.privateHole) : p.hole;
              const cards = recorded
                ? recorded.mask
                  ? knownCards?.map((c, i) => (recorded.mask & (1 << i) ? c : null))
                  : undefined
                : inspectAllCards || own || revealed
                  ? knownCards
                  : undefined;
              const folded = frame.folded.includes(p.seat);
              const active = !frame.isShowdown && actingSeat === p.seat;
              const action = actions.get(p.seat) ?? null;
              const stack = frame.stacks[p.seat];
              const winner = frame.isShowdown && p.won > 0;
              const showMade =
                !!knownCards?.length &&
                (inspectAllCards
                  ? frame.streetKey !== 'preflop' && frame.key !== 'deal'
                  : (frame.isShowdown && (own || revealed)) ||
                    (revealed && frame.streetKey !== 'preflop' && frame.key !== 'deal'));
              const madeLabel = showMade ? madeLabelFor(model, frame, p.userId, knownCards) : null;
              const bet = betChipOffsetPx(spot, markerSize, pods[index]);
              const collect = chipCollectOffsetPx(spot, markerSize, pods[index]);
              const pos = {
                '--bet-offset-x': bet.x + 'px',
                '--bet-offset-y': bet.y + 'px',
                '--collect-dx': collect.x + 'px',
                '--collect-dy': collect.y + 'px',
                left: spot.x + '%',
                top: spot.y + '%',
                '--seat-layer': seatLayer(spot.y),
                '--deal-from-x': 50 - spot.x + 'cqw',
                '--deal-from-y': 50 - spot.y + 'cqh',
                '--fold-to-x': 50 - spot.x + 'cqw',
                '--fold-to-y': 50 - spot.y + 'cqh',
              } as CSSProperties;
              return (
                <div
                  key={p.seat}
                  data-seat-wrapper={p.seat}
                  style={pos}
                  className={`seat-wrapper${own ? ' seat-wrapper--hero' : ''}${spot.y < 20 ? (isTournament ? ' seat-wrapper--cap' : ' seat-wrapper--top seat-wrapper--cap') : ''}${revealed ? ' seat-wrapper--showing' : ''}`}
                >
                  <SeatSlot
                    seatNumber={p.seat}
                    player={{
                      id: p.userId,
                      name: p.username,
                      avatar,
                      frame: p.frame,
                      aura: p.aura,
                      stack: recorded ? Math.max(0, recorded.stack) : (stack ?? 0),
                      stackPending: recorded ? recorded.stack < 0 : stack == null,
                      status:
                        recorded?.status ??
                        (folded ? 'folded' : action === 'all_in' ? 'all_in' : 'active'),
                      isHero: own,
                      showCards: recorded
                        ? !own && recorded.mask > 0
                        : (inspectAllCards && !own && !!cards?.length) || revealed,
                      holeCards: cards ?? undefined,
                    }}
                    position={
                      (appearance?.positions
                        ? appearance.positions[p.seat - 1]
                        : p.position) as PositionBadge
                    }
                    isActive={active}
                    lastAction={recorded ? recorded.action : action}
                    lastBetAmount={recorded?.bet ?? frame.committed[p.seat]}
                    showStackInBB={showStackInBB}
                    handInPlay={!frame.isShowdown}
                    holeCardCount={
                      discardedSeatsByFrame.has(p.seat) ? Math.max(2, holeCount - 1) : holeCount
                    }
                    isDealing={frame.key === 'deal'}
                    isMucking={motion.fold === p.seat}
                    isCollectingChips={motion.sweep.includes(p.seat)}
                    isWinner={winner}
                    winnerDisplayActive={winner}
                    netWinAmount={recorded?.net ?? (winner ? p.won : undefined)}
                    showAvatar={!!avatar && appearance?.showAvatars !== false}
                    bigBlind={model.bigBlind}
                    deckStyle={deckStyle}
                    cardBack={appearance?.cardBack}
                    playSounds={false}
                    recordedGesture={recorded?.gesture}
                    recordedCardsCovered={recorded?.covered}
                    {...recorded?.bits}
                  />
                  {(inspectAllCards
                    ? !revealed && !p.hole && !!cards?.length
                    : own && !revealed && !!cards?.length) && (
                    <span className="hr-seat__private">
                      {inspectAllCards ? 'Not Shown' : privateOwnerTag}
                    </span>
                  )}
                  {madeLabel && (
                    <span
                      className={`shared-table-stage__made${winner ? ' shared-table-stage__made--winner' : ''}`}
                    >
                      {madeLabel}
                    </span>
                  )}
                </div>
              );
            })}
          </TableScene>
          {appearance?.chips && (
            <RecordedChips
              chips={appearance.chips}
              bigBlind={showStackInBB ? model.bigBlind : 0}
              scaler={scaler}
              playing={playing}
              rate={rate}
              offset={offset}
            />
          )}
        </section>
        {profiles?.model === model && profiles.avatars.size > 0 && (
          <p className="shared-table-stage__credit">
            Original Appearance Unrecorded · Showing Current Club Arena Avatars
          </p>
        )}
      </FaceDeckContext.Provider>
    </TableAnimationClock.Provider>
  );
}
