import type { KeyboardEvent, MouseEvent } from 'react';
import { promoBannerUrl, showFallbackArt } from '../../lib/promoArt';
import {
  EFFORT_LABELS,
  firstPayoutLine,
  holdLine,
  isFastCreditOffer,
  microTaskImageSrcSet,
  microTaskTimeLine,
  type EarnOffer,
  type MicroTaskViewMode,
} from '../../lib/earnDiamondsFeed';
import './ClubPromotions.css';
import './MicroTasksGuide.css';

export { microTaskImageSrcSet };

function StarIcon({ filled = true }: { filled?: boolean }) {
  return (
    <svg
      className="micro-task-card__rating-star"
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  );
}

/** Real feed flags only: payout boosted, ending soon, previously installed. */
export function OfferFlagBadges({ offer }: { offer: EarnOffer }) {
  return (
    <>
      {offer.payoutBoosted && (
        <span className="micro-task-card__badge micro-task-card__badge--boosted">
          Payout Boosted
        </span>
      )}
      {offer.endingSoon && (
        <span className="micro-task-card__badge micro-task-card__badge--ending">Ending Soon</span>
      )}
      {offer.previouslyInstalled && (
        <span className="micro-task-card__badge micro-task-card__badge--installed">
          Previously Installed
        </span>
      )}
    </>
  );
}

/** How much work it is, said first. Nothing when the server did not say. */
export function EffortLabel({ offer }: { offer: EarnOffer }) {
  if (!offer.effort) return null;
  return (
    <span className="micro-effort" data-effort={offer.effort}>
      {EFFORT_LABELS[offer.effort]}
    </span>
  );
}

/** What a player should know before pressing Start: first money, waits, cautions. */
export function OfferFacts({ offer }: { offer: EarnOffer }) {
  const first = firstPayoutLine(offer);
  const hold = holdLine(offer);
  if (!first && !hold && !offer.warnings && !offer.paidBefore) return null;
  return (
    <span className="micro-facts">
      {first && <span className="micro-facts__first">{first}</span>}
      {offer.paidBefore && <span>Players Have Been Paid For This</span>}
      {hold && <span>{hold}</span>}
      {offer.warnings && (
        <span className="micro-facts__warnings">
          {offer.warnings.map((warning) => (
            <span key={warning}>{warning}</span>
          ))}
        </span>
      )}
    </span>
  );
}

function BookmarkIcon({ saved }: { saved: boolean }) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill={saved ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    </svg>
  );
}

/** One Earn Diamonds offer as a full-width tournament-style promo card or compact row. */
export default function MicroTaskCard({
  offer,
  onStart,
  viewMode = 'cards',
  actionLabel = 'Start',
  saved = false,
  onToggleSave,
  reason,
}: {
  offer: EarnOffer;
  onStart: (offer: EarnOffer) => void;
  viewMode?: MicroTaskViewMode;
  actionLabel?: string;
  saved?: boolean;
  /** Without it the card has no save key. */
  onToggleSave?: (offerId: string) => void;
  /** One line on why this card leads. */
  reason?: string;
}) {
  const image = offer.image || promoBannerUrl('fallback');
  const srcSet = microTaskImageSrcSet(image);
  const milestoneCount = offer.milestones.length;
  const rating = offer.rating === null ? null : offer.rating.toFixed(1);
  const ratingWords = `Rated ${rating} Out Of 5 From ${offer.ratingCount} Player ${offer.ratingCount === 1 ? 'Rating' : 'Ratings'}`;
  const fastCredit = isFastCreditOffer(offer);

  const handleCardKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onStart(offer);
    }
  };

  const handleSaveClick = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    onToggleSave?.(offer.id);
  };

  if (viewMode === 'compact') {
    return (
      <div
        role="button"
        tabIndex={0}
        className="micro-task-compact-row"
        data-featured={offer.featured ? 'true' : undefined}
        onClick={() => onStart(offer)}
        onKeyDown={handleCardKeyDown}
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
          onError={showFallbackArt}
        />
        <span className="micro-task-compact-row__body">
          <span className="micro-task-compact-row__title">{offer.title}</span>
          {reason && <span className="micro-reason">{reason}</span>}
          <span className="micro-task-compact-row__meta">
            <EffortLabel offer={offer} />
            {rating && (
              <span className="micro-task-card__rating-inline" role="img" aria-label={ratingWords}>
                <StarIcon />
                <span>
                  {rating} ({offer.ratingCount})
                </span>
              </span>
            )}
            <span>{microTaskTimeLine(offer)}</span>
            {fastCredit && (
              <span className="micro-task-card__badge micro-task-card__badge--fast-credit">
                Fast Credit
              </span>
            )}
            {offer.recommended && (
              <span className="micro-task-card__badge micro-task-card__badge--matched">
                Matched
              </span>
            )}
            <OfferFlagBadges offer={offer} />
            {milestoneCount > 0 && (
              <span className="micro-task-card__badge micro-task-card__badge--milestones">
                {milestoneCount} {milestoneCount === 1 ? 'Milestone' : 'Milestones'}
              </span>
            )}
          </span>
          <OfferFacts offer={offer} />
        </span>
        <span className="micro-task-compact-row__cta">
          <b className="micro-task-compact-row__payout">
            {offer.payoutDiamonds.toLocaleString('en-US')} Diamonds
          </b>
          <span className="micro-task-compact-row__cta-actions">
            {onToggleSave && (
              <button
                type="button"
                className={
                  saved
                    ? 'micro-task-card__save micro-task-card__save--compact micro-task-card__save--saved'
                    : 'micro-task-card__save micro-task-card__save--compact'
                }
                aria-label={saved ? `Remove ${offer.title} From Saved` : `Save ${offer.title}`}
                aria-pressed={saved}
                onClick={handleSaveClick}
              >
                <BookmarkIcon saved={saved} />
              </button>
            )}
            <span className="micro-task-compact-row__go">{actionLabel}</span>
          </span>
        </span>
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      className="micro-task-card micro-task-card-v3"
      data-action={actionLabel}
      data-featured={offer.featured ? 'true' : undefined}
      onClick={() => onStart(offer)}
      onKeyDown={handleCardKeyDown}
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
          onError={showFallbackArt}
        />
        {onToggleSave && (
          <button
            type="button"
            className={
              saved ? 'micro-task-card__save micro-task-card__save--saved' : 'micro-task-card__save'
            }
            aria-label={saved ? `Remove ${offer.title} From Saved` : `Save ${offer.title}`}
            aria-pressed={saved}
            onClick={handleSaveClick}
          >
            <BookmarkIcon saved={saved} />
          </button>
        )}
        {rating && (
          <span className="micro-task-card__rating" role="img" aria-label={ratingWords}>
            <StarIcon />
            <b>{rating}</b>
            <small>({offer.ratingCount})</small>
          </span>
        )}
        <span className="micro-task-card__hero-overlay">
          <span className="micro-task-card__title">{offer.title}</span>
        </span>
      </span>

      <span className="micro-task-card__body">
        {reason && <span className="micro-reason">{reason}</span>}
        <span className="micro-task-card__desc">{offer.description}</span>
        <OfferFacts offer={offer} />
        <span className="micro-task-card__footer">
          <span className="micro-task-card__meta">
            <EffortLabel offer={offer} />
            <span>{microTaskTimeLine(offer)}</span>
            {offer.payoutDiamonds > 0 && (
              <b className="micro-task-card__diamonds">
                {offer.payoutDiamonds.toLocaleString('en-US')} Diamonds
              </b>
            )}
            {fastCredit && (
              <span className="micro-task-card__badge micro-task-card__badge--fast-credit">
                Fast Credit
              </span>
            )}
            {offer.recommended && (
              <span className="micro-task-card__badge micro-task-card__badge--matched">
                Matched
              </span>
            )}
            <OfferFlagBadges offer={offer} />
            {milestoneCount > 0 && (
              <span className="micro-task-card__badge micro-task-card__badge--milestones">
                {milestoneCount} {milestoneCount === 1 ? 'Milestone' : 'Milestones'}
              </span>
            )}
          </span>
          <span className="micro-task-card__go">{actionLabel}</span>
        </span>
      </span>
    </div>
  );
}
