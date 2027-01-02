import type { SatellitesState } from './useSatellites';

type Card = SatellitesState['cards'][number];

/** The lowest price among satellites still taking entries, and the next start. */
export function satelliteWayIn(cards: readonly Card[], now: number) {
  const open = cards.filter((card) => {
    if (card.status !== 'registering' || !card.startsAt) return false;
    if (card.maxPlayers && card.fieldKnown && card.registeredPlayers >= card.maxPlayers) {
      return false;
    }
    const start = new Date(card.startsAt).getTime();
    return Number.isFinite(start) && start > now;
  });
  if (open.length === 0) return null;
  const cheapest = open.reduce((best, card) => (card.buyIn < best.buyIn ? card : best));
  const next = open.reduce((best, card) =>
    new Date(card.startsAt!).getTime() < new Date(best.startsAt!).getTime() ? card : best
  );
  return { cheapest, nextStart: new Date(next.startsAt!) };
}
