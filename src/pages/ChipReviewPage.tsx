/**
 * One chip dump flag, the player association (Friends & Referrals), the full
 * Hand Replayer showing every street, action and both hands involved, and the
 * owner's two decision buttons. The critical Messenger message links here, so
 * the owner can inspect the hand and decide on one screen (Dan 2026-12-25).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import { ArenaState } from '../components/ops/ArenaOps';
import HandReplay, { type ReplaySource } from '../components/replay/HandReplay';
import CardImage from '../components/table/CardImage';
import { sortCardsByRank } from '../lib/tableCardDisplay';
import {
  confirmChipDump,
  readChipDumpReview,
  releasePromoIntegrityCase,
  type ChipDumpHandReplayPayload,
  type ChipDumpReview,
} from '../services/PromoIntegrityService';
import type { DeckCard, StoredCard } from '../utils/deckCards';
import { formatWalletChips } from '../utils/format';
import { reportError } from '../utils/errorReporter';
import { buildReplay, replayInputFromRow, type HandHistoryRowLike } from '../utils/handReplay';
import './ChipReviewPage.css';

const when = (at: string) =>
  new Date(at).toLocaleString('en-US', {
    timeZone: 'America/Chicago',
    dateStyle: 'medium',
    timeStyle: 'short',
  }) + ' Chicago';

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function buildInspectionReplaySource(
  payload: ChipDumpHandReplayPayload | null | undefined,
  tableName: string | null,
  anchorUserId: string
): ReplaySource | null {
  if (!payload || !isRecord(payload.row)) return null;
  try {
    const row = payload.row as HandHistoryRowLike;
    const model = buildReplay(
      replayInputFromRow(row, {
        privateHoleCards: payload.private_hole_cards as Record<string, StoredCard[]>,
        discardedCards: payload.discarded_cards as Record<string, StoredCard>,
      })
    );
    if (model.players.length === 0) return null;
    const showdownByUser = new Map<string, Record<string, unknown>>();
    if (Array.isArray(row.showdown)) {
      for (const entry of row.showdown) {
        if (isRecord(entry) && typeof entry.user_id === 'string') {
          showdownByUser.set(entry.user_id, entry);
        }
      }
    }
    const reveals: Record<string, { mucked?: boolean } | undefined> = {};
    for (const player of model.players) {
      const entry = showdownByUser.get(player.userId);
      reveals[player.userId] = entry ? { mucked: entry.mucked === true } : undefined;
    }
    return {
      model,
      sharedTable: null,
      tableName: tableName || 'Table',
      handNumber: model.handNumber,
      gameType:
        typeof row.game_variant === 'string' && row.game_variant
          ? row.game_variant.toUpperCase()
          : 'NLH',
      viewerId: anchorUserId,
      reveals,
      viewerFacts: null,
      inspectAllCards: true,
    };
  } catch (failure) {
    reportError(failure, 'ChipReviewPage.replay');
    return null;
  }
}

function playerCardsFor(source: ReplaySource | null, userId: string): DeckCard[] {
  const player = source?.model.players.find((item) => item.userId === userId);
  const raw = player?.hole ?? player?.privateHole ?? null;
  return raw && raw.length > 0 ? sortCardsByRank(raw) : [];
}

function playerOutcomeFor(source: ReplaySource | null, userId: string): string {
  if (!source) return '';
  const sd = source.model.showdown.find((item) => item.userId === userId && item.boardIndex === 0);
  if (sd?.handName) return sd.handName;
  const folded = source.model.streets.some((st) =>
    st.rows.some((row) => row.userId === userId && row.verb === 'fold')
  );
  if (folded) return 'Folded';
  const player = source.model.players.find((item) => item.userId === userId);
  return player && player.won > 0 ? 'Won Pot' : '';
}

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

  const replaySource = useMemo(
    () =>
      review
        ? buildInspectionReplaySource(review.hand_replay, review.table_name, review.loser_id)
        : null,
    [review]
  );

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
  const loserCards = review ? playerCardsFor(replaySource, review.loser_id) : [];
  const winnerCards = review ? playerCardsFor(replaySource, review.winner_id) : [];
  const boards = (replaySource?.model.boards ?? []).filter((cards) => cards.length > 0);
  const loserOutcome = review ? playerOutcomeFor(replaySource, review.loser_id) : '';
  const winnerOutcome = review ? playerOutcomeFor(replaySource, review.winner_id) : '';

  return (
    <main className="arena-workspace chip-review">
      <ArenaWorkspaceHeader
        area="integrity"
        title="Chip Dump Review"
        summary="Inspect Player Associations, Both Dealt Hands, And The Full Hand Replay Before Deciding."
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

          {review.association && (
            <section className="arena-case" aria-labelledby="chip-review-association">
              <h2 className="arena-section-title" id="chip-review-association">
                Player Association (Friends &amp; Referrals)
              </h2>
              <p
                className={
                  review.association.associated
                    ? 'chip-review__assoc-badge chip-review__assoc-badge--flagged'
                    : 'chip-review__assoc-badge'
                }
              >
                {review.association.summary}
              </p>
              <dl className="chip-review__facts">
                <div>
                  <dt>Friends</dt>
                  <dd>{review.association.friends}</dd>
                </div>
                <div>
                  <dt>Referrals</dt>
                  <dd>{review.association.referrals}</dd>
                </div>
              </dl>
            </section>
          )}

          <section className="arena-case" aria-labelledby="chip-review-decision">
            <h2 className="arena-section-title" id="chip-review-decision">
              {review.status === 'pending' ? 'Your Decision' : 'Decided'}
            </h2>
            <p role="status">
              {review.status === 'released'
                ? 'The Chips Were Released. Both Players Can Use Promos Again.'
                : review.status === 'confirmed'
                  ? 'Confirmed As A Chip Dump. Both Players Were Notified By Smarter.Poker Official, The Chips Stay On Hold, And Neither Player Can Get Signup Chips Or Join The Bankroll Challenge.'
                  : 'Release Frees The Chips And Clears Both Players. Confirm Notifies Both Players Via Smarter.Poker Official, Keeps The Chips On Hold, And Bars Both Players From Signup Chips And The Bankroll Challenge.'}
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

          {replaySource && (
            <section className="arena-case" id="replayer" aria-labelledby="chip-review-replayer">
              <h2 className="arena-section-title" id="chip-review-replayer">
                Hand Replayer &amp; Both Hands Involved
              </h2>
              <div className="chip-review__hands-grid">
                <div className="chip-review__hand-box">
                  <div className="chip-review__hand-meta">
                    <strong>{loser}</strong>
                    <span>
                      Lost {formatWalletChips(review.amount)}
                      {loserOutcome ? ` · ${loserOutcome}` : ''}
                    </span>
                  </div>
                  <div className="chip-review__cards">
                    {loserCards.length > 0 ? (
                      loserCards.map((card, index) => (
                        <CardImage key={`loser-${index}`} card={card} size="xs" />
                      ))
                    ) : (
                      <span>Cards Not Recorded</span>
                    )}
                  </div>
                </div>
                <div className="chip-review__hand-box">
                  <div className="chip-review__hand-meta">
                    <strong>{winner}</strong>
                    <span>Won Pot{winnerOutcome ? ` · ${winnerOutcome}` : ''}</span>
                  </div>
                  <div className="chip-review__cards">
                    {winnerCards.length > 0 ? (
                      winnerCards.map((card, index) => (
                        <CardImage key={`winner-${index}`} card={card} size="xs" />
                      ))
                    ) : (
                      <span>Cards Not Recorded</span>
                    )}
                  </div>
                </div>
                {boards.map((boardCards, boardIndex) => (
                  <div className="chip-review__hand-box" key={`board-${boardIndex}`}>
                    <div className="chip-review__hand-meta">
                      <strong>
                        {boards.length > 1 ? `Board ${boardIndex + 1}` : 'Final Board'}
                      </strong>
                      {boardIndex === 0 && (
                        <span>Pot {formatWalletChips(replaySource.model.potTotal)}</span>
                      )}
                    </div>
                    <div className="chip-review__cards">
                      {boardCards.map((card, index) => (
                        <CardImage key={`board-${boardIndex}-${index}`} card={card} size="xs" />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <div className="chip-review__replayer-frame">
                <HandReplay source={replaySource} />
              </div>
            </section>
          )}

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
                    <span>
                      {other.loser_id === review.loser_id ? loser : winner} Lost{' '}
                      {formatWalletChips(other.amount)}, {when(other.created_at)}
                    </span>{' '}
                    <Link className="chip-review__other-link" to={`/chip-review/${other.case_id}`}>
                      Replay Hand
                    </Link>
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
