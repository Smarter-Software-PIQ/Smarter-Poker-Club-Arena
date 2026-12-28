import { useCallback, useEffect, useRef, useState } from 'react';
import type { UpcomingAddOn } from './useTournamentAddOnBreak';

/**
 * A seated player hears about the add-on before the break, once (2026-12-27).
 *
 * The break lasts 60 or 90 seconds and was the first a player saw of the price.
 * Somebody short of chips could not get more in that time. In the two weeks to
 * December 27, 17 of the 39 people still in at a paid event's break added on.
 *
 * It waits until the player is out of the hand, says it once per event, and says
 * nothing to somebody who already has the add-on. It sells nothing: the offer at
 * the break is unchanged.
 */
const SEEN_KEY = 'ca:add-on-heads-up:';
const told = new Set<string>();
/** Room for the balance read that starts with the notice. */
export const ADD_ON_HEADS_UP_DELAY_MS = 1_500;

const wholeOrCents = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 2 });

export function addOnHeadsUpText(p: {
  cost: number;
  chips: number;
  balance: number | null;
  units: string;
  automatic: boolean;
}): string {
  const offer = `Add-On Break After This Level: ${wholeOrCents(p.cost)} ${p.units} Adds ${wholeOrCents(p.chips)} To Your Stack.`;
  if (p.balance === null || !Number.isFinite(p.balance)) return offer;
  if (p.balance < p.cost)
    return `${offer} You Have ${wholeOrCents(p.balance)} And Need ${wholeOrCents(p.cost - p.balance)} More.`;
  return p.automatic
    ? `${offer} Your Auto Add-On Is On.`
    : `${offer} You Have ${wholeOrCents(p.balance)}.`;
}

function alreadyTold(tournamentId: string): boolean {
  if (told.has(tournamentId)) return true;
  try {
    return sessionStorage.getItem(SEEN_KEY + tournamentId) !== null;
  } catch {
    return false;
  }
}

function remember(tournamentId: string): void {
  told.add(tournamentId);
  try {
    sessionStorage.setItem(SEEN_KEY + tournamentId, '1');
  } catch {
    /* A refused store costs one repeat after a reload, never the notice. */
  }
}

/** For tests: a fresh page. */
export function forgetAddOnHeadsUps(): void {
  told.clear();
}

export function useAddOnHeadsUp(p: {
  tournamentId: string | null;
  /** In a chair with chips. An observer is never told. */
  seated: boolean;
  /** Out of the current hand, on the table being looked at. */
  quiet: boolean;
  alreadyOwned: boolean;
  balance: number | null;
  units: string;
  automatic: boolean;
  refreshBalance: () => void;
  show: (text: string) => void;
}): (offer: UpcomingAddOn) => void {
  const [offer, setOffer] = useState<UpcomingAddOn | null>(null);
  const latest = useRef(p);
  latest.current = p;

  const breakIsNext = useCallback((next: UpcomingAddOn) => {
    if (alreadyTold(next.tournamentId)) return;
    setOffer((prev) => (prev?.tournamentId === next.tournamentId ? prev : next));
  }, []);

  const due =
    offer !== null &&
    offer.tournamentId === p.tournamentId &&
    p.seated &&
    p.quiet &&
    !p.alreadyOwned;
  useEffect(() => {
    if (!due || !offer || alreadyTold(offer.tournamentId)) return;
    latest.current.refreshBalance();
    const timer = setTimeout(() => {
      if (alreadyTold(offer.tournamentId)) return;
      remember(offer.tournamentId);
      const { balance, units, automatic, show } = latest.current;
      show(addOnHeadsUpText({ cost: offer.cost, chips: offer.chips, balance, units, automatic }));
    }, ADD_ON_HEADS_UP_DELAY_MS);
    return () => clearTimeout(timer);
  }, [due, offer]);

  return breakIsNext;
}
