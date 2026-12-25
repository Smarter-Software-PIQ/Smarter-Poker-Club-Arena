/**
 * One chip dump flag and its two answers. The critical Messenger message links
 * here, so the owner can decide without opening a player's page. The server
 * decides who may read it and what a decision does (Dan 2026-12-25).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { ArenaState } from '../components/ops/ArenaOps';
import {
  confirmChipDump,
  readChipDumpReview,
  releasePromoIntegrityCase,
  type ChipDumpReview,
} from '../services/PromoIntegrityService';
import { formatWalletChips } from '../utils/format';
import { reportError } from '../utils/errorReporter';
import './ChipReviewPage.css';

const when = (at: string) =>
  new Date(at).toLocaleString('en-US', {
    timeZone: 'America/Chicago',
    dateStyle: 'medium',
    timeStyle: 'short',
  }) + ' Chicago';

export default function ChipReviewPage() {
  const { caseId = '' } = useParams();
  const [review, setReview] = useState<ChipDumpReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    try {
      const next = await readChipDumpReview(caseId, current.signal);
      if (!current.signal.aborted) {
        setReview(next);
        setError(null);
      }
    } catch (failure) {
      if (current.signal.aborted) return;
      reportError(failure, 'ChipReviewPage.read');
      setReview(null);
      setError(failure instanceof Error ? failure.message : 'This Review Could Not Be Read');
    }
  }, [caseId]);

  useEffect(() => {
    setReview(null);
    setError(null);
    setArmed(false);
    void load();
    return () => request.current?.abort();
  }, [load]);

  const decide = async (release: boolean) => {
    if (saving) return;
    // A release cannot be taken back, so it asks for a second tap.
    if (release && !armed) {
      setArmed(true);
      return;
    }
    setSaving(true);
    try {
      if (release) await releasePromoIntegrityCase(caseId, 'Released From The Chip Dump Review');
      else await confirmChipDump(caseId);
      setArmed(false);
      await load();
    } catch (failure) {
      reportError(failure, 'ChipReviewPage.decide');
      setError(failure instanceof Error ? failure.message : 'The Decision Could Not Be Saved');
    } finally {
      setSaving(false);
    }
  };

  const loser = review?.loser || 'Unknown Player';
  const winner = review?.winner || 'Unknown Player';
  return (
    <main className="arena-workspace chip-review">
      <ArenaWorkspaceHeader
        area="integrity"
        title="Chip Dump Review"
        summary="One Hand Was Flagged. Release The Chips, Or Confirm It Was A Dump."
      />
      {error && (
        <ArenaState
          tone="error"
          title={error}
          actions={
            <button type="button" onClick={() => void load()}>
              Try Again
            </button>
          }
        />
      )}
      {!review && !error && <ArenaState tone="loading" title="Reading The Review..." />}
      {review && (
        <>
          <section className="arena-case" aria-labelledby="chip-review-hand">
            <h2 className="arena-section-title" id="chip-review-hand">
              The Hand
            </h2>
            <p className="chip-review__headline">
              {loser} Lost <strong>{formatWalletChips(review.amount)}</strong> Promo Chips To{' '}
              {winner}
            </p>
            <dl className="chip-review__facts">
              <div>
                <dt>Still On Hold</dt>
                <dd>{formatWalletChips(review.held)}</dd>
              </div>
              <div>
                <dt>Club</dt>
                <dd>{review.club_name || 'Unknown'}</dd>
              </div>
              <div>
                <dt>Table</dt>
                <dd>{review.table_name || 'Unknown'}</dd>
              </div>
              <div>
                <dt>When</dt>
                <dd>{when(review.created_at)}</dd>
              </div>
            </dl>
          </section>
          <section className="arena-case" aria-labelledby="chip-review-decision">
            <h2 className="arena-section-title" id="chip-review-decision">
              {review.status === 'pending' ? 'Your Decision' : 'Decided'}
            </h2>
            <p role="status">
              {review.status === 'released'
                ? 'The Chips Were Released. Both Players Can Use Promos Again.'
                : review.status === 'confirmed'
                  ? 'Confirmed As A Chip Dump. The Chips Stay On Hold, And Neither Player Can Get Signup Chips Or Join The Bankroll Challenge.'
                  : 'Release Frees The Chips And Clears Both Players. Confirm Keeps The Chips On Hold And Both Players Out Of Signup Chips And The Bankroll Challenge.'}
              {review.decided_at ? ` ${when(review.decided_at)}.` : ''}
            </p>
            {review.status !== 'released' && (
              <div className="arena-switch arena-ops-keys chip-review__keys">
                <button type="button" disabled={saving} onClick={() => void decide(true)}>
                  {armed ? 'Tap Again To Release' : 'Release The Chips'}
                </button>
                {review.status === 'pending' && (
                  <button type="button" disabled={saving} onClick={() => void decide(false)}>
                    Confirm The Dump
                  </button>
                )}
              </div>
            )}
          </section>
          <section className="arena-case" aria-labelledby="chip-review-players">
            <h2 className="arena-section-title" id="chip-review-players">
              These Two Players
            </h2>
            {review.between_them.length === 0 ? (
              <p>No Other Promo Chip Hands Between Them In The Last 30 Days.</p>
            ) : (
              <ul className="chip-review__others">
                {review.between_them.map((other) => (
                  <li key={other.case_id}>
                    {other.loser_id === review.loser_id ? loser : winner} Lost{' '}
                    {formatWalletChips(other.amount)}, {when(other.created_at)}
                  </li>
                ))}
              </ul>
            )}
            <div className="arena-switch arena-ops-keys chip-review__keys">
              <Link to={`/clubs/${review.club_id}/members/${review.loser_id}`}>{loser}</Link>
              <Link to={`/clubs/${review.club_id}/members/${review.winner_id}`}>{winner}</Link>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
