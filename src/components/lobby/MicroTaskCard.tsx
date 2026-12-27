import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { promoBannerUrl, showFallbackArt } from '../../lib/promoArt';
import {
  EFFORT_LABELS,
  holdLine,
  taskWords,
  microTaskImageSrcSet,
  microTaskSuccessLine,
  microTaskTimeLine,
  needsPhone,
  payLine,
  phoneLine,
  watchMicroTaskCardView,
  type EarnOffer,
} from '../../lib/earnDiamondsFeed';
import MicroTaskProblem from './MicroTaskProblem';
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

/** WHAT YOU DO, step by step, in full (Dan, 2026-12-25). A task the server sent no
 *  steps for says the partner's whole description instead. */
export function TaskSteps({ offer }: { offer: EarnOffer }) {
  if (!offer.toDo) {
    return <p className="micro-steps__words">{taskWords(offer.details || offer.description)}</p>;
  }
  return (
    <div className="micro-steps">
      <b>What You Do</b>
      <ol>
        {offer.toDo.map((step) => (
          <li key={step}>{taskWords(step)}</li>
        ))}
      </ol>
    </div>
  );
}

/** When the Diamonds come, and what to know before pressing Start. */
export function OfferFacts({ offer }: { offer: EarnOffer }) {
  const hold = holdLine(offer);
  return (
    <div className="micro-facts">
      <span className="micro-facts__pay">{payLine(offer)}</span>
      {hold && <span>{hold}</span>}
      {offer.paidBefore && <span>Players Have Been Paid For This</span>}
      {!offer.featured && !offer.moneyTask && (
        <span>Never Pay To Earn Diamonds. Stop If Asked To Buy Anything.</span>
      )}
      {offer.warnings && (
        <span className="micro-facts__warnings">
          {offer.warnings.map((warning) => (
            <span key={warning}>{warning}</span>
          ))}
        </span>
      )}
    </div>
  );
}

/** THE TASK'S PICTURE. The app's own when the partner sent one, on a plain panel so a
 *  square icon is whole, and ours otherwise or when theirs will not load. The box
 *  around it has its own shape, so neither changes the size of anything. */
export function TaskPicture({
  offer,
  className,
  lazy = false,
}: {
  offer: EarnOffer;
  className: string;
  lazy?: boolean;
}) {
  const [lost, setLost] = useState<string | null>(null);
  const [wide, setWide] = useState<string | null>(null);
  const image = offer.image || promoBannerUrl('fallback');
  const srcSet = microTaskImageSrcSet(image);
  const loading = lazy ? 'lazy' : undefined;
  const app = offer.appImage;
  if (app && lost !== app) {
    return (
      <img
        key={app}
        className={`${className} micro-app-picture`}
        data-wide={wide === app || undefined}
        src={app}
        alt=""
        width={1600}
        height={640}
        loading={loading}
        decoding="async"
        onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
          if (naturalWidth >= naturalHeight * 1.7) setWide(app);
        }}
        onError={() => setLost(app)}
      />
    );
  }
  return (
    <img
      key={image}
      className={className}
      src={image}
      srcSet={srcSet}
      sizes={srcSet ? '(max-width: 640px) 100vw, 680px' : undefined}
      alt=""
      width={1600}
      height={800}
      loading={loading}
      decoding="async"
      onError={showFallbackArt}
    />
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

/** One task. The card says the whole job, so nobody has to open it to find out. */
export default function MicroTaskCard({
  offer,
  onStart,
  saved = false,
  onToggleSave,
  player,
  clickTime,
}: {
  offer: EarnOffer;
  onStart: (offer: EarnOffer) => void;
  saved?: boolean;
  /** Without it the card has no save key. */
  onToggleSave?: (offerId: string) => void;
  player?: string;
  clickTime?: string;
}) {
  const id = useId();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const toPhone = needsPhone(offer);
  const rating = offer.rating === null ? null : offer.rating.toFixed(1);
  const ratingWords = `Rated ${rating} Out Of 5 From ${offer.ratingCount} Player ${offer.ratingCount === 1 ? 'Rating' : 'Ratings'}`;

  useEffect(() => {
    const node = cardRef.current;
    if (!node) return;
    return watchMicroTaskCardView(node, offer);
    // The card is the same task while its id stays; a newer feed row must not send a second view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer.id, offer.provider, offer.title, offer.category, offer.listingProof]);

  const handleCardKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onStart(offer);
    }
  };

  const card = (
    <div
      ref={cardRef}
      role="button"
      tabIndex={0}
      className="micro-task-card micro-task-card-v3"
      data-featured={offer.featured ? 'true' : undefined}
      aria-labelledby={`${id}-title ${id}-pay ${id}-go`}
      aria-describedby={`${id}-says`}
      onClick={() => onStart(offer)}
      onKeyDown={handleCardKeyDown}
    >
      <div className="micro-task-card__hero">
        <TaskPicture offer={offer} className="micro-task-card__banner" lazy />
        {rating && (
          <span className="micro-task-card__rating" role="img" aria-label={ratingWords}>
            <StarIcon />
            <b>{rating}</b>
            <small>({offer.ratingCount})</small>
          </span>
        )}
      </div>

      <div className="micro-task-card__body">
        <div className="micro-task-card__title" id={`${id}-title`}>
          {taskWords(offer.title)}
        </div>
        <div className="micro-task-card__meta">
          <b className="micro-task-card__diamonds" id={`${id}-pay`}>
            {offer.milestones.length > 1 && 'Up To '}
            {offer.payoutDiamonds.toLocaleString('en-US')} Diamonds
          </b>

          <EffortLabel offer={offer} />
          <span>{microTaskTimeLine(offer)}</span>
          {microTaskSuccessLine(offer) ? <span>{microTaskSuccessLine(offer)}</span> : null}
          <OfferFlagBadges offer={offer} />
        </div>
        <div className="micro-task-card__says" id={`${id}-says`}>
          <TaskSteps offer={offer} />
          <OfferFacts offer={offer} />
          {toPhone && <span className="micro-runs-on">{phoneLine(offer)}</span>}
        </div>
        <span className="micro-task-card__go" id={`${id}-go`}>
          {toPhone ? 'View Requirements' : 'Start'}
        </span>
      </div>
    </div>
  );
  const problem = player ? (
    <MicroTaskProblem
      offer={offer}
      player={player}
      clickTime={clickTime || new Date().toISOString()}
    />
  ) : null;
  if (!onToggleSave && !problem) return card;
  // Beside the card, not inside it: a key inside a key cannot be reached by a screen reader.
  return (
    <div className="micro-task-slot">
      {card}
      {onToggleSave && (
        <button
          type="button"
          className={
            saved ? 'micro-task-card__save micro-task-card__save--saved' : 'micro-task-card__save'
          }
          aria-label={
            saved ? `Remove ${taskWords(offer.title)} From Saved` : `Save ${taskWords(offer.title)}`
          }
          aria-pressed={saved}
          onClick={() => onToggleSave(offer.id)}
        >
          <BookmarkIcon saved={saved} />
        </button>
      )}
      {problem}
    </div>
  );
}
