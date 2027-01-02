import { useId, useState } from 'react';
import type { EarnOffer } from '../../lib/earnDiamondsFeed';
import { OFFER_PROBLEMS, submitOfferProblem } from '../../lib/microTasksPlayer';
import './ClubPromotions.css';

export const PROBLEM_WITH_OFFER = 'Problem With This Offer?';

/** Opens a Help Ticket about this task. The server adds the player, the click and the partner. */
export default function MicroTaskProblem({ offer }: { offer: Pick<EarnOffer, 'id' | 'provider'> }) {
  const field = useId();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ ok: boolean; words: string } | null>(null);

  const send = async () => {
    setBusy(true);
    const result = await submitOfferProblem({
      provider: offer.provider,
      offerId: offer.id,
      reason,
      note,
    });
    setBusy(false);
    setAnswer({
      ok: result.ok,
      words: !result.ok
        ? result.error
        : result.ticket
          ? `Your Ticket Is ${result.ticket}${result.ticketStatusWords ? `. ${result.ticketStatusWords}` : ''}`
          : 'Your Report Was Sent.',
    });
  };

  return (
    <div className="micro-task-problem arena-workspace">
      <button
        type="button"
        className="micro-task-problem__open"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {PROBLEM_WITH_OFFER}
      </button>
      {open && answer?.ok && <p role="status">{answer.words}</p>}
      {open && !answer?.ok && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <div className="arena-switch arena-ops-keys" role="group" aria-label="What Went Wrong">
            {OFFER_PROBLEMS.map((row) => (
              <button
                key={row.id}
                type="button"
                aria-pressed={reason === row.id}
                onClick={() => setReason(row.id)}
              >
                {row.label}
              </button>
            ))}
          </div>
          <label htmlFor={field}>What Happened</label>
          <textarea
            id={field}
            className="arena-ops-well"
            value={note}
            maxLength={500}
            rows={3}
            onChange={(event) => setNote(event.target.value)}
          />
          <div className="arena-switch arena-ops-primary">
            <button
              type="submit"
              disabled={busy || !reason || (reason === 'other' && !note.trim())}
            >
              {busy ? 'Sending...' : 'Send Report'}
            </button>
          </div>
          {answer && <p role="alert">{answer.words}</p>}
        </form>
      )}
    </div>
  );
}
