import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getAnimationSpeed } from '../../utils/animationSpeed';
import { gameChips } from '../../utils/bonusGameBudget';
import { soundService } from '../../services/SoundService';
import { triggerHaptic } from '../../services/HapticService';
import { TapHaptic } from '../haptics/TapHaptic';
import styles from './MinesGrid.module.css';
import { cutFixed } from '../../utils/format';
/**
 * The gem and the mine a tile turns over. The geometry is the original art; the
 * palette is the house one (2026-09-25): the gem is cut from light blue
 * (#45adff), royal blue (#1877f2) and chrome white, and the mine is a gunmetal
 * body on chrome spikes whose only colour is its bust-red fuse tip.
 */
export function GemArt({ mine = false }: { mine?: boolean }) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}assets/diamond-spins/${mine ? 'mines-chrome-hazard-v2.webp' : 'mines-cut-sapphire-v2.webp'}`}
      alt=""
      className={styles.gem}
      data-cut-diamond={!mine || undefined}
      data-chrome-mine={mine || undefined}
      draggable={false}
    />
  );
}
/** A signed chip amount: "+4.33 Chips", "-0.90 Chips", "0.00 Chips". */
export const signedChips = (amount: number) => {
  const cents = Math.round(amount * 100);
  return `${cents < 0 ? '-' : cents > 0 ? '+' : ''}${gameChips(Math.abs(cents) / 100)} Chips`;
};
/** The two readouts every Mines player weighs: what the board is worth now, above the
 * stake, and what the next safe tile adds. Before the first pick the board is worth
 * the stake itself (1.00x), so the profit starts at zero and the next tile's gain is
 * its prize above the stake. A finished round reads its booked chips against the stake. */
export function minesReadouts(input: {
  phase: 'idle' | 'open' | 'cashed' | 'lost';
  picks: number;
  prizes: readonly number[];
  betChips: number;
  payoutChips?: number;
  /** A sealed game: the player picks nothing, so the board names its top prize instead. */
  playOut?: boolean;
  /** The least a sealed game pays, in chips. */
  floorChips?: number | null;
}) {
  const { phase, picks, prizes, betChips, payoutChips, playOut } = input;
  const reached = picks > 0 ? (prizes[picks - 1] ?? betChips) : betChips;
  const value =
    phase === 'lost' ? (payoutChips ?? 0) : phase === 'cashed' ? (payoutChips ?? reached) : reached;
  const multiplier = betChips > 0 ? value / betChips : 0;
  const next = prizes[picks];
  // A SEALED GAME IS WORTH ITS GUARANTEE BEFORE A GEM OPENS, never zero (2026-12-24). It
  // cannot lose the stake, so it states the prize itself rather than a profit from 1.00x.
  if (playOut) {
    const waiting = picks === 0 && phase !== 'cashed';
    const chips = waiting ? (input.floorChips ?? betChips * 1.5) : value;
    return {
      totalLabel: `${waiting ? 'Pays At Least' : 'Prize'} (${cutFixed(betChips > 0 ? chips / betChips : 0, 2)}x)`,
      totalProfit: `${gameChips(chips)} Chips`,
      nextLabel: 'Top Prize',
      nextProfit: `${gameChips(prizes[prizes.length - 1])} Chips`,
    };
  }
  return {
    totalLabel: `Total Profit (${cutFixed(multiplier, 2)}x)`,
    totalProfit: signedChips(value - betChips),
    nextLabel: 'Profit On Next Tile',
    nextProfit:
      phase === 'lost'
        ? 'Round Over'
        : phase === 'cashed'
          ? 'Win Booked'
          : next === undefined
            ? 'Limit Reached'
            : signedChips(next - value),
  };
}
/** Read by assistive technology, never drawn. */
const SPOKEN_ONLY = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
} as const;
/** The cascade ripples out from the tile that ended the round, one ring at a time. */
export const cascadeDelay = (cell: number, origin: number, stepMs: number) => {
  const distance =
    Math.abs(Math.floor(cell / 5) - Math.floor(origin / 5)) + Math.abs((cell % 5) - (origin % 5));
  return distance * stepMs;
};
export default function MinesGrid({
  pendingMine = null,
  picked,
  mines,
  phase,
  busy,
  notWon = false,
  onPick,
  onSettled,
  roundId,
  prizes,
  betChips,
  payoutChips,
  playOut = false,
  floorChips = null,
}: {
  playOut?: boolean;
  /** The least a sealed game pays, in chips. */
  floorChips?: number | null;
  pendingMine?: number | null;
  picked: number[];
  mines: number[] | null;
  phase: 'idle' | 'open' | 'cashed' | 'lost';
  busy: boolean;
  /** Nothing is on its way: the game has to be won on Diamond Spins first. */
  notWon?: boolean;
  onPick: (cell: number) => void;
  onSettled?: () => void;
  roundId?: string;
  /** Chip prizes per safe pick for this round or its quote. */
  prizes?: readonly number[];
  /** The stake in chips. */
  betChips?: number;
  /** The settled chips of a finished round. */
  payoutChips?: number;
}) {
  const terminal = phase === 'cashed' || phase === 'lost';
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  /**
   * THE BOARD IS HEARD AS IT TURNS (2026-09-26). A tile flips, or the mine
   * blasts, on the render that shows it, so the cue is played from the effect
   * that follows that render: a crystalline chime for a gem, climbing with
   * each gem found this round, a blast for the mine, the booked sting for a
   * win. Each fires once per change; a new round (or a board that mounts on a
   * round already in progress) starts from where it stands, silently.
   * Reduced motion keeps every cue: only the motion collapses.
   */
  const heard = useRef({ roundId, picks: picked.length, phase });
  const lastPick = picked[picked.length - 1];
  const lastIsMine = lastPick !== undefined && (mines?.includes(lastPick) ?? false);
  useEffect(() => {
    const was = heard.current;
    heard.current = { roundId, picks: picked.length, phase };
    if (was.roundId !== roundId) return;
    const picks = picked.length;
    if (phase === 'lost') {
      if (was.phase !== 'lost') soundService.playMinesExplosion(getAnimationSpeed());
      return;
    }
    if (picks > was.picks && !lastIsMine) soundService.playMinesGem(picks);
    if (phase === 'cashed' && was.phase !== 'cashed')
      soundService.playBonusBooked(
        betChips && betChips > 0 && payoutChips !== undefined ? payoutChips / betChips : 1
      );
  }, [roundId, phase, picked.length, lastIsMine, betChips, payoutChips]);
  const speed = getAnimationSpeed();
  const readouts =
    prizes && betChips !== undefined && betChips > 0
      ? minesReadouts({
          phase,
          picks: picked.length,
          prizes,
          betChips,
          payoutChips,
          playOut,
          floorChips,
        })
      : null;
  const origin = picked[picked.length - 1] ?? 12;
  // Tiles a round in play can reach stay in the tab order even while they
  // cannot be pressed (a pick is out, or the tile is already turned): a
  // browser drops focus from a control the moment it is disabled, and every
  // pick used to throw a keyboard player back to the top of the page. Only a
  // board with no round in play is taken out of the tab order.
  const live = phase === 'open' || (phase === 'idle' && !busy);
  // What the last pick turned over, said once by the status beside the board.
  const last = picked[picked.length - 1];
  const outcome =
    last === undefined ? '' : `Tile ${last + 1} Is A ${mines?.includes(last) ? 'Mine' : 'Gem'}.`;
  return (
    <>
      <div
        key={`${roundId}:${phase}`}
        className={styles.board}
        role="group"
        aria-label="Diamond Mines Board"
        data-motion="keep"
        data-terminal={terminal}
        // Before the first pick the board runs its attract: a slow light sweep.
        data-attract={!terminal && picked.length === 0 ? 'true' : undefined}
        style={
          terminal
            ? {
                animationDuration: `${1800 * speed}ms`,
                animationPlayState: visible ? 'running' : 'paused',
              }
            : undefined
        }
        onAnimationEnd={(event) => {
          if (terminal && event.target === event.currentTarget) onSettled?.();
        }}
      >
        {readouts && (
          <dl className={styles.readouts} aria-live="polite">
            <div>
              <dt>{readouts.totalLabel}</dt>
              <dd data-sign={readouts.totalProfit.startsWith('-') ? 'loss' : 'gain'}>
                {readouts.totalProfit}
              </dd>
            </div>
            <div>
              <dt>{readouts.nextLabel}</dt>
              <dd>{readouts.nextProfit}</dd>
            </div>
          </dl>
        )}
        {phase === 'lost' &&
          lastIsMine &&
          createPortal(
            <div data-mine-impact aria-hidden="true" className={styles.blastWave} />,
            document.body
          )}
        <div className={styles.stage}>
          <div className={styles.grid}>
            {Array.from({ length: 25 }, (_, cell) => {
              const mine = mines?.includes(cell) ?? false,
                selected = picked.includes(cell),
                revealed = selected || mines !== null,
                // A tile the player turned over flips as it is picked; on the final
                // reveal the rest of the board turns over in a ripple from the last pick,
                // while the picks already showing stay put (the hit mine blasts instead).
                cascade = terminal && !selected,
                flip = revealed && (!terminal || cascade),
                refused = busy || selected;
              return (
                <button
                  key={cell}
                  type="button"
                  className={styles.tile}
                  data-revealed={revealed}
                  data-mine={revealed && mine}
                  data-picked={selected}
                  data-pending={(pendingMine === cell && !selected) || undefined}
                  data-hit={selected && mine}
                  data-flip={flip}
                  data-cascade={cascade}
                  style={
                    cascade
                      ? {
                          animationDelay: `${cascadeDelay(cell, origin, 70 * speed)}ms`,
                          animationDuration: `${420 * speed}ms`,
                        }
                      : live && refused
                        ? // Reads and responds to a pointer exactly as a disabled tile did.
                          { pointerEvents: 'none' }
                        : undefined
                  }
                  aria-label={`Tile ${cell + 1}${revealed ? (mine ? ', Mine' : ', Gem') : ''}`}
                  disabled={!live}
                  aria-disabled={live ? refused : undefined}
                  onClick={() => {
                    if (!live || refused) return;
                    // Inside the tap, where a phone allows a buzz: the pick is felt
                    // the moment the finger lands (the gem or the mine is felt
                    // again when the board shows it).
                    triggerHaptic('selection');
                    onPick(cell);
                  }}
                >
                  <TapHaptic disabled={!live || refused} radius="3px" />
                  {revealed ? (
                    <GemArt mine={mine} />
                  ) : (
                    <>
                      <span className={styles.seal} aria-hidden="true">
                        <svg
                          viewBox="0 0 100 100"
                          className={styles.sealedEmblem}
                          aria-hidden="true"
                        >
                          <path d="M18 39 34 21H66L82 39 50 81Z" />
                          <path d="M18 39H82M34 21 38 39 50 81 62 39 66 21M38 39 50 21 62 39" />
                        </svg>
                      </span>
                      <span className={styles.number}>{String(cell + 1).padStart(2, '0')}</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </div>
        <p
          className={styles.caption}
          data-attract-prompt={(phase === 'idle' && !busy) || undefined}
          aria-live="polite"
        >
          {mines
            ? phase === 'lost'
              ? 'A Mine Ended The Round. Every Mine And Gem Is Revealed.'
              : `${playOut ? 'Prize Paid' : 'Win Booked'}. Every Mine And Gem Is Revealed.`
            : pendingMine !== null
              ? `Revealing Tile ${pendingMine + 1}`
              : playOut
                ? phase === 'open'
                  ? 'Your Gems Are Opening'
                  : 'Your Board Is Sealed And Ready'
                : phase === 'open'
                  ? 'Select A Diamond'
                  : notWon
                    ? 'Win This Game On Diamond Spins To Open The Board'
                    : busy
                      ? 'Preparing Your Board'
                      : 'Select Any Diamond To Start'}
        </p>
      </div>
      {/* Outside the keyed board, which a finished round rebuilds for its reveal:
        a live region is only read out when it changes, never when it is new.
        Hidden by its own style, so it stays unseen wherever the board is drawn. */}
      <p role="status" aria-live="polite" style={SPOKEN_ONLY}>
        {outcome}
      </p>
    </>
  );
}
