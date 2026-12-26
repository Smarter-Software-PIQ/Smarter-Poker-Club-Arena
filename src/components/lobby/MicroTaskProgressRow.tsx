import { useId, useState } from 'react';
import { promoBannerUrl, showFallbackArt } from '../../lib/promoArt';
import {
  TASK_STAGES,
  askForTaskHelp,
  completedWasPaid,
  countPaidMilestones,
  formatMissingClaimCountdown,
  microTaskImageSrcSet,
  microTaskTimeLine,
  monthDay,
  type EarnCompletedOffer,
  type EarnInProgressOffer,
} from '../../lib/earnDiamondsFeed';
import './ClubPromotions.css';
import './MicroTasksGuide.css';

type Standing = Pick<EarnInProgressOffer, 'stage' | 'stageNote' | 'releaseAt'>;

/** Where this task's Diamonds are: the stage, then the server's sentence. */
function StageLine({ stage, stageNote, releaseAt }: Standing) {
  if (!stage && !stageNote) return null;
  const words =
    stage === 'held' && releaseAt
      ? `Held Until ${monthDay(releaseAt)}`
      : stage
        ? TASK_STAGES[stage]
        : null;
  return (
    <span className="micro-stage" data-stage={stage}>
      {words && <b>{words}</b>}
      {stageNote && <span>{stageNote}</span>}
    </span>
  );
}

function Thumb({ image: raw }: { image: string }) {
  const image = raw || promoBannerUrl('fallback');
  const srcSet = microTaskImageSrcSet(image);
  return (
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
  );
}

/** Need Help? opens a Help Ticket about this one task and says what happened. */
function TaskHelp({
  item,
  onSent,
}: {
  item: { id: string; offerId?: string; provider: string };
  onSent: () => void;
}) {
  const field = useId();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ ok: boolean; words: string } | null>(null);
  if (answer?.ok) {
    return (
      <p className="micro-help__said" role="status">
        {answer.words}
      </p>
    );
  }
  return (
    <form
      className="micro-help"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setAnswer(null);
        void askForTaskHelp(item, note).then((next) => {
          setBusy(false);
          setAnswer(next);
          if (next.ok) onSent();
        });
      }}
    >
      <label htmlFor={field}>What Went Wrong? (Optional)</label>
      <input
        id={field}
        className="arena-ops-well"
        value={note}
        maxLength={500}
        onChange={(event) => setNote(event.target.value)}
      />
      {answer && <p role="alert">{answer.words}</p>}
      <div className="arena-switch">
        <button type="submit" disabled={busy}>
          {busy ? 'Sending' : 'Send Help Request'}
        </button>
      </div>
    </form>
  );
}

/** One started task: where it stands, how far along, and what to press next. */
export function InProgressRow({
  item,
  claimed,
  claiming,
  onContinue,
  onClaim,
}: {
  item: EarnInProgressOffer;
  claimed: boolean;
  claiming: boolean;
  onContinue: (item: EarnInProgressOffer) => void;
  onClaim: (item: EarnInProgressOffer) => void;
}) {
  const [help, setHelp] = useState<'closed' | 'open' | 'sent'>('closed');
  const total = item.milestones.length;
  const paid = countPaidMilestones(item);
  const working = !item.stage || item.stage === 'started' || item.stage === 'waiting';
  const countdown = working && !claimed ? formatMissingClaimCountdown(item) : null;
  return (
    <article className="micro-progress arena-ledger-row" aria-label={item.title}>
      <Thumb image={item.image} />
      <div className="micro-progress__body">
        <h4>{item.title}</h4>
        <p>
          {microTaskTimeLine(item)} · <b>{item.payoutDiamonds.toLocaleString('en-US')} Diamonds</b>
        </p>
        <StageLine {...item} />
        {total > 1 && (
          <span
            className="micro-task-history-row__progress"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={paid}
            aria-label={`${paid} Of ${total} Steps Paid`}
          >
            <span className="micro-task-history-row__progress-track">
              <span
                className="micro-task-history-row__progress-fill"
                style={{ width: `${Math.round((paid / total) * 100)}%` }}
              />
            </span>
            <small>
              {paid} Of {total} Steps Paid
            </small>
          </span>
        )}
        {working && item.typicalCreditMinutes ? (
          <p>Typical Credit: ~{item.typicalCreditMinutes} Min</p>
        ) : null}
        {countdown && <p>Missing Diamonds? Unlocks In {countdown}</p>}
        {claimed && <p>Claim Sent</p>}
      </div>
      <div className="arena-switch micro-progress__keys">
        {working && item.clickUrl && (
          <button
            type="button"
            className="micro-progress__continue"
            onClick={() => onContinue(item)}
          >
            Continue
          </button>
        )}
        {!claimed && item.canClaimMissing && (
          <button type="button" disabled={claiming} onClick={() => onClaim(item)}>
            {claiming ? 'Sending...' : 'Report Missing Diamonds'}
          </button>
        )}
        {help !== 'sent' && (
          <button
            type="button"
            aria-expanded={help === 'open'}
            onClick={() => setHelp(help === 'open' ? 'closed' : 'open')}
          >
            Need Help?
          </button>
        )}
      </div>
      {help !== 'closed' && <TaskHelp item={item} onSent={() => setHelp('sent')} />}
    </article>
  );
}

/** One finished task, and whether its Diamonds came. */
export function CompletedRow({ item }: { item: EarnCompletedOffer }) {
  const [help, setHelp] = useState<'closed' | 'open' | 'sent'>('closed');
  const amount = `${item.payoutDiamonds.toLocaleString('en-US')} Diamonds`;
  return (
    <article className="micro-progress arena-ledger-row" aria-label={item.title}>
      <Thumb image={item.image} />
      <div className="micro-progress__body">
        <h4>{item.title}</h4>
        <p>
          {item.categoryLabel}
          {!item.stage &&
            ` · ${
              item.status === 'screened_out'
                ? 'Screen-Out Paid'
                : item.status === 'reversed'
                  ? 'Reversed'
                  : 'Credited'
            }`}
        </p>
        {item.payoutDiamonds > 0 && (
          <p>
            <b>{completedWasPaid(item) ? `+${amount}` : amount}</b>
          </p>
        )}
        <StageLine {...item} />
      </div>
      {item.stage && help !== 'sent' && (
        <div className="arena-switch micro-progress__keys">
          <button
            type="button"
            aria-expanded={help === 'open'}
            onClick={() => setHelp(help === 'open' ? 'closed' : 'open')}
          >
            Need Help?
          </button>
        </div>
      )}
      {help !== 'closed' && <TaskHelp item={item} onSent={() => setHelp('sent')} />}
    </article>
  );
}
