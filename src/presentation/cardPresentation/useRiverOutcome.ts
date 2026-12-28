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
  seat: number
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
  return JSON.stringify({ tableId, hand, ids, variant, turn: board.slice(0, 4), hands });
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
      const { variant, turn, hands } = JSON.parse(key);
      worker.postMessage({ variant, turn, hands });
    } catch {
      // An unavailable worker is no proof. Keep server exact equity active.
      stop();
    }
    return stop;
  }, [key]);
  return !!key && key === proof;
}
