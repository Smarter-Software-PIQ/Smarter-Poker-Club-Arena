import { useEffect, useState } from 'react';
import { readLocalSession } from '../../lib/authUtils';
import { reportError } from '../../utils/errorReporter';
import { formatTournamentTitle } from '../../utils/formatGameTitle';
import { titleCase } from '../../utils/titleCase';
import { FREE_BUY_LABEL } from '../../utils/freeBuy';
import { upNextPath, upNextTimeWords, type UpNextOffer } from '../../lib/upNextEvents';
import './UpNextEvents.css';

/** Opening an event's page would take a player off a table still being played. */
const playingATable = () => Number(document.body?.getAttribute('data-ca-live-tables') ?? '0') > 0;

/**
 * UP NEXT, ON THE RESULT CARD (2026-12-31). A knocked-out player was handed a
 * place and a way back to the club's front page. These are up to two events of
 * the same club or union they can enter now, under the card that is already
 * open, never a popup of their own.
 *
 * CHROME ROWS, NOT LINK TEXT (2027-01-01). The first version copied the Earn
 * Diamonds line (underlined blue text on a bare strip). Each event is now a
 * chrome ledger row in a thin chrome case, the same arena chrome family as the
 * HUD recap under the same card: the whole row is the tap target and its right
 * end carries a chrome key with a chevron.
 * Law: tests/up-next-and-start-here-wear-chrome.law.test.tsx.
 *
 * It offers. It never registers, never spends and never opens anything by
 * itself: the only way out of here is the player's own tap, through `onOpen`,
 * to the event's details page where Register still asks.
 * Law: tests/a-prompt-offers-and-never-moves-the-player.law.test.ts.
 */
export default function UpNextEvents({
  tournamentId,
  userId,
  playedPrice,
  formatPrice,
  onOpen,
}: {
  /** The event this card reports. */
  tournamentId: string;
  /** Whoever the card belongs to. Without it, nothing is read. */
  userId?: string;
  /** What they paid, fee included, when the card knows it. */
  playedPrice?: number | null;
  /** The card's own money words, so a Diamond event reads in Diamonds. */
  formatPrice: (amount: number) => string;
  /** Leaves for the event's page, however this surface closes itself. */
  onOpen: (path: string) => void;
}) {
  const viewer = readLocalSession()?.userId;
  const player = userId && userId === viewer ? userId : undefined;
  const [offers, setOffers] = useState<UpNextOffer[]>([]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setOffers([]);
    if (!player || !tournamentId) return undefined;
    let current = true;
    const controller = new AbortController();
    // Loaded here, not with the card: a result that has nothing to offer from
    // must not make every card download the read.
    import('../../services/upNextEventsFeed')
      .then(({ readUpNextEvents }) =>
        readUpNextEvents({ tournamentId, userId: player, playedPrice, signal: controller.signal })
      )
      .then((next) => {
        if (current) setOffers(next);
      })
      .catch((err) => {
        if (current) reportError(err, 'UpNextEvents.read_failed', { tournamentId });
      });
    return () => {
      current = false;
      controller.abort();
    };
  }, [player, tournamentId, playedPrice]);

  // The countdown stays true while the card is open; it starts nothing else.
  useEffect(() => {
    if (offers.length === 0) return undefined;
    const tick = setInterval(() => setNow(Date.now()), 20_000);
    return () => clearInterval(tick);
  }, [offers.length]);

  if (!player || playingATable()) return null;
  // An event whose start has passed while the card sat open is no longer "next".
  const shown = offers.filter((o) => o.lateRegistration || (o.startsAtMs ?? 0) > now);
  if (shown.length === 0) return null;
  return (
    <section className="up-next" role="group" aria-label="Up Next">
      <h3 className="up-next__title">Up Next</h3>
      <ul className="up-next__rows">
        {shown.map((offer) => (
          <li key={offer.id}>
            <button
              type="button"
              className="up-next__row"
              onClick={() => onOpen(upNextPath(offer))}
            >
              <span className="up-next__copy">
                <strong>{titleCase(formatTournamentTitle(offer.name))}</strong>
                <small>
                  {offer.price <= 0 ? FREE_BUY_LABEL : `Buy-In ${formatPrice(offer.price)}`}
                  {' \u00b7 '}
                  {upNextTimeWords(offer, now)}
                </small>
              </span>
              <span className="up-next__go" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
