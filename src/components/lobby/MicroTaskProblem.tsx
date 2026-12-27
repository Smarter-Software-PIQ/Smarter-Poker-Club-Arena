import { useId, useState } from 'react';
import {
  MISSING_CREDIT_BUTTON,
  partnerLabel,
  taskWords,
  type EarnInProgressOffer,
  type EarnOffer,
} from '../../lib/earnDiamondsFeed';
import { submitOfferProblem } from '../../lib/microTasksPlayer';
import './ClubPromotions.css';

export const PROBLEM_WITH_OFFER = 'Problem With This Offer?';

/** Opens a support ticket prefilled with offer id, click time, provider and player. */
export default function MicroTaskProblem({
  offer,
  player,
  clickTime,
  inProgressItem,
  onMissingCredit,
}: {
  offer: Pick<EarnOffer, 'id' | 'provider' | 'title'>;
  player: string;
  clickTime: string;
  inProgressItem?: EarnInProgressOffer | null;
  onMissingCredit?: (item: EarnInProgressOffer) => void;
}) {
  const field = useId();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ ok: boolean; words: string } | null>(null);

  const send = async () => {
    setBusy(true);
    const result = await submitOfferProblem({
      provider: offer.provider,
      offerId: offer.id,
      clickTime,
      note,
    });
    setBusy(false);
    if (result.ok) {
      setAnswer({
        ok: true,
        words: result.ticket
          ? `Your Ticket Is ${result.ticket}${result.ticketStatusWords ? `. ${result.ticketStatusWords}` : ''}`
          : 'Your Report Was Sent.',
      });
    } else {
      setAnswer({ ok: false, words: result.error });
    }
  };

  return (
    <div className="micro-task-problem">
      <button
        type="button"
        className="micro-task-problem__open"
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
      >
        {PROBLEM_WITH_OFFER}
      </button>
      {open && (
        <form
          className="micro-task-problem__form"
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <p>
            Offer {offer.id} · {partnerLabel(offer.provider)} · {taskWords(offer.title)}
          </p>
          <p>Clicked {clickTime}</p>
          <p>Player {player}</p>
          <label htmlFor={field}>What Happened</label>
          <textarea
            id={field}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={3}
          />
          <button type="submit" disabled={busy || note.trim().length === 0}>
            {busy ? 'Sending...' : 'Send Report'}
          </button>
          {inProgressItem?.canClaimMissing && onMissingCredit && (
            <button type="button" onClick={() => onMissingCredit(inProgressItem)}>
              {MISSING_CREDIT_BUTTON}
            </button>
          )}
          {answer && <p role={answer.ok ? 'status' : 'alert'}>{answer.words}</p>}
        </form>
      )}
    </div>
  );
}
