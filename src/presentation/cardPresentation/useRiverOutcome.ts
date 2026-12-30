import RiverOutcomeWorker from './riverOutcome.worker.ts?worker';
import { useEffect, useState } from 'react';
import type { Card } from '../../components/table/CardImage';
import type { SeatPlayer } from '../../components/table/SeatSlot';

/** No river value, chip values, or identities go to the evaluator. */
export function riverFieldKey(
  tableId: string | undefined,
  hand: number,
  variant: string,
  board: Card[],
  players: (SeatPlayer | null)[],
  seat: number,
  claimants?: unknown
): string | null {
  if (
    !tableId ||
    !Number.isSafeInteger(hand) ||
    hand <= 0 ||
    (board.length !== 4 && board.length !== 5)
  )
    return null;
  const hero = players[seat - 1];
  if (!hero?.isHero || !hero.holeCards?.length) return null;
  const hands = [hero.holeCards];
  const ids = [hero.id];
  for (const p of players) {
    if (!p || p === hero || p.status === 'folded' || p.waitingForButton || p.seatArrival) continue;
    if (!p.showCards || !p.holeCards?.length || !p.id || ids.includes(p.id)) return null;
    hands.push(p.holeCards);
    ids.push(p.id);
  }
  if (hands.length < 2 || hands.some((h) => h.some((c) => !c))) return null;
  const claimantMasks = publicClaimants(ids, claimants);
  return JSON.stringify({
    tableId,
    hand,
    ids,
    variant,
    turn: board.slice(0, 4),
    hands,
    claimantMasks,
  });
}

export function publicClaimants(ids: string[], pots: unknown): number[] | undefined {
  if (!Array.isArray(pots) || !pots.length || pots.length > 9 || ids.length > 9) return;
  const masks = new Set<number>();
  for (const pot of pots) {
    if (
      !Array.isArray(pot) ||
      pot.length < 2 ||
      new Set(pot).size !== pot.length ||
      !pot.every((id) => typeof id === 'string' && ids.includes(id))
    )
      return;
    if (pot.includes(ids[0])) {
      let mask = 0;
      for (let i = 1; i < ids.length; i++) if (pot.includes(ids[i])) mask |= 1 << (i - 1);
      masks.add(mask);
    }
  }
  // No proof if a live hand is missing from the main pot.
  if (!masks.has((1 << (ids.length - 1)) - 1)) return;
  return [...masks];
}

/** Start on the tabled turn. Duplicate snapshots and the river itself retain
 * one key. No old hand's reply can ever disable the viewer's next peel. */
export function useRiverOutcomeFixed(key: string | null): boolean {
  const [proof, setProof] = useState<string | null>(null);
  useEffect(() => {
    if (!key || typeof Worker === 'undefined') return;
    let worker: Worker | undefined;
    const stop = () => {
      worker?.terminate();
      worker = undefined;
    };
    try {
      worker = new RiverOutcomeWorker();
      worker.onmessage = ({ data }) => {
        if (worker && data === true) setProof(key);
        stop();
      };
      worker.onmessageerror = stop;
      worker.onerror = stop;
      const { variant, turn, hands, claimantMasks } = JSON.parse(key);
      worker.postMessage({ variant, turn, hands, ...(claimantMasks ? { claimantMasks } : {}) });
    } catch {
      // An unavailable worker is no proof. Keep server exact equity active.
      stop();
    }
    return stop;
  }, [key]);
  return !!key && key === proof;
}
