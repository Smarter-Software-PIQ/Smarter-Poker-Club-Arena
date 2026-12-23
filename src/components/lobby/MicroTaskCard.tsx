import { promoBannerUrl } from '../../lib/promoArt';
import type { EarnOffer } from '../../lib/earnDiamondsFeed';
import './ClubPromotions.css';

function minutesLine(offer: EarnOffer): string {
  if (offer.estimatedMinutes == null) return offer.categoryLabel;
  const minutes = Math.round(offer.estimatedMinutes);
  return `${offer.categoryLabel} · ${minutes} Min`;
}

/** One Earn Diamonds offer as a full-width tournament-style promo card. */
export default function MicroTaskCard({
  offer,
  onStart,
}: {
  offer: EarnOffer;
  onStart: (offer: EarnOffer) => void;
}) {
  const image = offer.image || promoBannerUrl('fallback');
  return (
    <button
      type="button"
      className="promo-card micro-task-card"
      data-action="Start"
      data-featured={offer.featured ? 'true' : undefined}
      onClick={() => onStart(offer)}
    >
      <img
        className="promo-card__banner"
        src={image}
        alt=""
        width={1600}
        height={800}
        loading="lazy"
        decoding="async"
      />
      <span className="promo-card__name">{offer.title}</span>
      <img
        className="promo-card__icon"
        src={image}
        alt=""
        width={512}
        height={512}
        loading="lazy"
        decoding="async"
      />
      <small>
        {minutesLine(offer)}
        {offer.payoutDiamonds > 0
          ? ` · ${offer.payoutDiamonds.toLocaleString('en-US')} Diamonds`
          : ''}
      </small>
    </button>
  );
}
