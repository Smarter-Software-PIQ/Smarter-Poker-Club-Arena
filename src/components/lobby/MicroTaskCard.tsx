import { promoBannerUrl } from '../../lib/promoArt';
import {
  microTaskImageSrcSet,
  type EarnOffer,
  type MicroTaskViewMode,
} from '../../lib/earnDiamondsFeed';
import './ClubPromotions.css';

export { microTaskImageSrcSet };

function minutesLine(offer: EarnOffer): string {
  const minutes = Math.max(1, Math.round(offer.estimatedMinutes));
  return `${offer.categoryLabel} · ${minutes} Min`;
}

/** One Earn Diamonds offer as a full-width tournament-style promo card or compact row. */
export default function MicroTaskCard({
  offer,
  onStart,
  viewMode = 'cards',
  actionLabel = 'Start',
}: {
  offer: EarnOffer;
  onStart: (offer: EarnOffer) => void;
  viewMode?: MicroTaskViewMode;
  actionLabel?: string;
}) {
  const image = offer.image || promoBannerUrl('fallback');
  const srcSet = microTaskImageSrcSet(image);
  const milestoneCount = offer.milestones.length;
  const ratingText = offer.rating.toFixed(1);
  const ratingCount = Math.max(7, Math.floor(offer.ratingCount || 7));

  if (viewMode === 'compact') {
    return (
      <button
        type="button"
        className="micro-task-compact-row"
        data-featured={offer.featured ? 'true' : undefined}
        onClick={() => onStart(offer)}
      >
        <img
          className="micro-task-compact-row__thumb"
          src={image}
          srcSet={srcSet}
          sizes={srcSet ? '56px' : undefined}
          alt=""
          width={112}
          height={112}
          loading="lazy"
          decoding="async"
        />
        <span className="micro-task-compact-row__body">
          <span className="micro-task-compact-row__title">{offer.title}</span>
          <span className="micro-task-compact-row__meta">
            <span>
              ★ {ratingText} ({ratingCount})
            </span>
            <span>· {minutesLine(offer)}</span>
            {offer.recommended && (
              <span className="micro-task-card__badge micro-task-card__badge--matched">
                Matched
              </span>
            )}
            {milestoneCount > 0 && (
              <span className="micro-task-card__badge micro-task-card__badge--milestones">
                {milestoneCount} {milestoneCount === 1 ? 'Milestone' : 'Milestones'}
              </span>
            )}
          </span>
        </span>
        <span className="micro-task-compact-row__cta">
          <b className="micro-task-compact-row__payout">
            {offer.payoutDiamonds.toLocaleString('en-US')} Diamonds
          </b>
          <span className="micro-task-compact-row__go">{actionLabel}</span>
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      className="micro-task-card micro-task-card-v3"
      data-action={actionLabel}
      data-featured={offer.featured ? 'true' : undefined}
      onClick={() => onStart(offer)}
    >
      <span className="micro-task-card__hero">
        <img
          className="micro-task-card__banner"
          src={image}
          srcSet={srcSet}
          sizes={srcSet ? '(max-width: 640px) 100vw, 420px' : undefined}
          alt=""
          width={1600}
          height={800}
          loading="lazy"
          decoding="async"
        />
        <span
          className="micro-task-card__rating"
          aria-label={`Rated ${ratingText} Out Of 5 From ${ratingCount} Player Ratings`}
        >
          <span className="micro-task-card__rating-star" aria-hidden="true">
            ★
          </span>
          <b>{ratingText}</b>
          <small>({ratingCount})</small>
        </span>
        <span className="micro-task-card__hero-overlay">
          <span className="micro-task-card__title">{offer.title}</span>
        </span>
      </span>

      <span className="micro-task-card__body">
        <span className="micro-task-card__desc">{offer.description}</span>
        <span className="micro-task-card__footer">
          <span className="micro-task-card__meta">
            <span>{minutesLine(offer)}</span>
            {offer.payoutDiamonds > 0 && (
              <b className="micro-task-card__diamonds">
                {offer.payoutDiamonds.toLocaleString('en-US')} Diamonds
              </b>
            )}
            {offer.recommended && (
              <span className="micro-task-card__badge micro-task-card__badge--matched">
                Matched
              </span>
            )}
            {milestoneCount > 0 && (
              <span className="micro-task-card__badge micro-task-card__badge--milestones">
                {milestoneCount} {milestoneCount === 1 ? 'Milestone' : 'Milestones'}
              </span>
            )}
          </span>
          <span className="micro-task-card__go">{actionLabel}</span>
        </span>
      </span>
    </button>
  );
}
