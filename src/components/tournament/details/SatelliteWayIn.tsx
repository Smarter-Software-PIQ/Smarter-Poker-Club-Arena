/**
 * THE CHEAP WAY IN IS ON THE EVENT'S FIRST SCREEN (owner 2027-01-01).
 *
 * The Satellites tab lists every qualifier, but only to a player who opens it.
 * On December 31 the 100 Chip Mystery Bounty had 215 entrants and no person,
 * with twelve satellites a day into it. This is one line on the page a player
 * lands on: the lowest price of a satellite that is open now, when the next one
 * starts, and a tap to the tab. Nothing renders when none is open.
 */
import { DIAMOND_UNIT_CENTS } from '../../../../server/src/tournament/tournamentUnit';
import { FREE_BUY_LABEL } from '../../../utils/freeBuy';
import { serverNow } from '../../../utils/serverClock';
import { tournamentRowUnitCents, type TabId } from './types';
import { useSatellites, type SatellitesState } from './useSatellites';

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

export default function SatelliteWayIn({
  tournamentId,
  currentUserId,
  onOpenTab,
}: {
  tournamentId: string;
  currentUserId?: string | null;
  onOpenTab: (tab: TabId) => void;
}) {
  const { cards } = useSatellites(tournamentId, currentUserId);
  const now = serverNow();
  const way = satelliteWayIn(cards, now);
  if (!way) return null;
  const { cheapest, nextStart } = way;
  const price =
    cheapest.buyIn === 0
      ? `With A ${FREE_BUY_LABEL}`
      : `For ${cheapest.buyIn} ${
          tournamentRowUnitCents(cheapest) === DIAMOND_UNIT_CENTS ? 'Diamonds' : 'Chips'
        }`;
  const sameDay = nextStart.toDateString() === new Date(now).toDateString();
  const when = nextStart.toLocaleString([], {
    ...(sameDay ? {} : { weekday: 'short' }),
    hour: 'numeric',
    minute: '2-digit',
  });
  return (
    <button
      type="button"
      className="dov-ladder-link dov-way-in"
      data-testid="satellite-way-in"
      onClick={() => onOpenTab('satellites')}
    >
      <strong>Win A Seat {price}</strong>
      <span>Next Satellite {when}</span>
    </button>
  );
}
