/**
 * THE POT IN THE MIDDLE ONLY GROWS WHEN CHIPS REACH IT (Dan 2026-12-18).
 *
 * The POT pill shows the collected pot: the engine's pot less the bets still
 * in front of the players. Two things made that figure jump about on a live
 * hand, both on one frame of Dan's recording each time:
 *
 *  1. The pot came from the engine's snapshot while the bets came from the
 *     felt, which a PLAYER_ACTION event raises first. An all-in for 2,127 was
 *     taken off a pot that did not contain it yet, so 1,821 fell to 0, the
 *     chips in the middle vanished, and it counted back up. TablePage now hands
 *     PotDisplay the pot and the bets of the SAME snapshot.
 *  2. A new street's snapshot (pot full, bets 0) lands just before the event
 *     that starts the chips sweeping in. The pill climbed, fell back when the
 *     chips were put back on the felt to be swept, then climbed again: 865,
 *     1,271, 865, 1,821. The rise now waits for the sweep that carries it.
 *
 * Everything else applies at once: a fall, a new hand, a push to the winner,
 * and a rise no chips were in front of the players for (an ante, a resync).
 */
import { useEffect, useReducer, useRef } from 'react';

/** How long a street's closing snapshot waits for the event that starts its
 *  sweep. They arrive together; this only bounds a sweep that never comes. */
export const SWEEP_ARM_MS = 250;

export interface CollectedPotState {
  hand: number;
  /** What the pill shows. */
  shown: number;
  /** Bets in front of the players on the last snapshot applied. */
  bets: number;
  sweeping: boolean;
  /** `arming`: waiting for the sweep to start. `sweeping`: for it to land. */
  hold: 'none' | 'arming' | 'sweeping';
}

export interface CollectedPotInput {
  hand: number;
  middle: number;
  bets: number;
  /** Undefined where nothing sweeps (a replay, a still): nothing is held. */
  sweeping: boolean | undefined;
  /** The pot is being pushed to a winner. */
  pushing: boolean;
}

export function nextCollectedPot(
  prev: CollectedPotState,
  input: CollectedPotInput
): CollectedPotState {
  const sweeping = input.sweeping === true;
  const base = { hand: input.hand, bets: input.bets, sweeping };
  const release: CollectedPotState = { ...base, shown: input.middle, hold: 'none' };
  if (
    input.sweeping === undefined ||
    input.pushing ||
    input.hand !== prev.hand ||
    input.middle <= prev.shown
  )
    return release;
  if (sweeping) return { ...base, shown: prev.shown, hold: 'sweeping' };
  // The chips have landed.
  if (prev.sweeping) return release;
  // The bets just left the snapshot and their sweep has not started yet.
  if (prev.hold === 'arming' || input.bets < prev.bets)
    return { ...base, shown: prev.shown, hold: 'arming' };
  return release;
}

export function useCollectedPot(input: CollectedPotInput): number {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const state = useRef<CollectedPotState>({
    hand: input.hand,
    shown: input.middle,
    bets: input.bets,
    sweeping: input.sweeping === true,
    hold: 'none',
  });
  // Resolved during render, like PotDisplay's own hand reset: an effect would
  // paint the wrong figure for a frame before correcting it.
  state.current = nextCollectedPot(state.current, input);
  const { shown, hold } = state.current;
  const { middle } = input;
  useEffect(() => {
    if (hold !== 'arming') return;
    const timer = setTimeout(() => {
      state.current = { ...state.current, shown: middle, hold: 'none' };
      rerender();
    }, SWEEP_ARM_MS);
    return () => clearTimeout(timer);
  }, [hold, middle]);
  return shown;
}
