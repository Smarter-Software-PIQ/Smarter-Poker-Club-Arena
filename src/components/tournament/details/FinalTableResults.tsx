import './DetailOverviewTab.css';
import { useEffect, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { runWithRequestDeadline } from '../../../utils/requestDeadline';
import { formatPrizeAtUnit, moneyWordAtUnit } from '../../../utils/format';
import { ordinal, type TournamentEntry } from './types';

interface Props {
  id: string;
  started?: string | null;
  ended?: string | null;
  entries: TournamentEntry[];
  unit: number;
}

// The final table is a recorded engine transition, not the top N finishers.
// Legacy transitions were backfilled with installation time. Require an
// in-event timestamp and evidence for each player before listing a finish.
export function FinalTableResults({ id, started, ended, entries, unit }: Props) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<number | null>();
  const start = Date.parse(started || ''),
    end = Date.parse(ended || '');
  useEffect(() => {
    if (!open) return;
    if (!(end > start)) {
      setAt(null);
      return;
    }
    const controller = new AbortController();
    setAt(undefined);
    void runWithRequestDeadline(
      (signal) =>
        supabase
          .from('tournament_final_table_events')
          .select('tournament_id, reached_at')
          .eq('tournament_id', id)
          .abortSignal(signal)
          .maybeSingle(),
      { signal: controller.signal }
    ).then(
      ({ data, error }) => {
        if (controller.signal.aborted) return;
        const time = Date.parse(data?.reached_at || '');
        setAt(!error && data?.tournament_id === id && time >= start && time <= end ? time : null);
      },
      () => {
        if (!controller.signal.aborted) setAt(null);
      }
    );
    return () => controller.abort();
  }, [open, id, start, end]);
  const finalists =
    typeof at !== 'number'
      ? []
      : entries
          .filter((entry) => {
            if (!Number.isSafeInteger(entry.position) || !entry.position || entry.position < 1)
              return false;
            if (entry.status === 'winner' && entry.position === 1) return true;
            const out = Date.parse(entry.eliminated_at || '');
            return (
              (entry.status === 'eliminated' || entry.status === 'finished') &&
              out > at &&
              out <= end
            );
          })
          .sort((a, b) => a.position! - b.position!);
  const amount = (value: number) => formatPrizeAtUnit(value, unit) + ' ' + moneyWordAtUnit(unit);
  return (
    <details className="dov-final" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Final Table Results</summary>
      {open &&
        (at === undefined ? (
          <p role="status">Checking Final Table…</p>
        ) : at === null ? (
          <p role="status">Final Table Time Unavailable. See Final Standings For All Finishes.</p>
        ) : (
          <>
            <p>
              Final Table Recorded{' '}
              {new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}{' '}
              · Confirmed Finishes Only
            </p>
            {finalists.length === 0 && <p>Individual Finishes Unavailable</p>}
            <ol>
              {finalists.map((entry) => (
                <li key={entry.id}>
                  <strong>{ordinal(entry.position)}</strong>
                  <span>{entry.username}</span>
                  <span>
                    {entry.prize != null && Number.isFinite(entry.prize) && entry.prize >= 0
                      ? amount(entry.prize)
                      : 'Unconfirmed'}
                    {Number(entry.bounty_winnings) > 0 && (
                      <small>Bounties: {amount(Number(entry.bounty_winnings))}</small>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </>
        ))}
    </details>
  );
}
