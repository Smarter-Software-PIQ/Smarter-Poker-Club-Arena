/**
 * The Positions tab of the Player Stats page (Stats Page Programme phase 2).
 *
 * One lazy chunk per tab. The page keeps the data, the range, the realtime
 * subscription and the header; this file is the markup that used to sit
 * inline in PlayerStatsPage.tsx under `showTab('positions')`, moved verbatim so
 * that a visitor to the default tab downloads only the default tab. The
 * conditions that gate the tab (`showTab`, `hasData`, `isOwnProfile`) stay in
 * the page, where `printing` can override them for the dossier.
 */
import './StatsReadouts.css';
import { useState, type ReactNode } from 'react';
import PanelBoundary from '../../components/stats/PanelBoundary';
import type { FullStats, HandEvidenceFilter } from './types';
import { STATS_FREE_LINE } from './format';
import MemberLock from '../../components/vip/MemberLock';
import { lazyWithRetry } from '../../utils/lazyWithRetry';

const PositionWinRates = lazyWithRetry(() => import('../../components/stats/PositionWinRates'));
const PositionalRadar = lazyWithRetry(() => import('../../components/stats/PositionalRadar'));

export interface PositionsTabProps {
  moreStats?: ReactNode;
  full: FullStats | null;
  panelResetKey: string;
  targetUserId: string | undefined;
  windowDays: number | null;
  openHandEvidence: (filter?: HandEvidenceFilter) => void;
}

const seats: Record<string, string> = {
  BTN: 'Button',
  CO: 'Cutoff',
  SB: 'Small Blind',
  BB: 'Big Blind',
  UTG: 'Under The Gun',
  MP: 'Middle Position',
  LJ: 'Lojack',
  HJ: 'Hijack',
  UNK: 'Unknown Seat',
};
export default function PositionsTab({
  full,
  moreStats,
  panelResetKey,
  targetUserId,
  windowDays,
  openHandEvidence,
}: PositionsTabProps) {
  const [reviewOpen, setReviewOpen] = useState(false);
  const maxRate = (full?.positions ?? []).reduce(
    (max, p) => Math.max(max, Math.abs(p.bb100 ?? 0)),
    0
  );
  return (
    <div className="stats-workbench stats-readouts">
      {full && full.positions.length > 0 && (
        <>
          <section className="arena-case stats-seat-review">
            <h2>
              Win Rate By Position<small>BB/100</small>
            </h2>
            {full.positions.map((p, index) => {
              const measured = p.bb100 !== null && p.hands_played > 0;
              const value = p.bb100 ?? 0;
              return (
                <button
                  type="button"
                  key={p.position}
                  data-scene={['strip', 'lounge', 'fountains', 'suite'][index % 4]}
                  onClick={() => openHandEvidence({ position: p.position })}
                >
                  <strong>
                    <span className="stats-seat-name">{seats[p.position] ?? p.position}</span>
                    <small>{p.hands_played.toLocaleString()} Hands</small>
                  </strong>
                  <span aria-hidden="true">
                    <i
                      data-loss={value < 0}
                      style={{
                        width: measured && maxRate ? (50 * Math.abs(value)) / maxRate + '%' : '0%',
                      }}
                    />
                  </span>
                  <b data-loss={value < 0}>
                    {measured ? (value > 0 ? '+' : '') + value.toFixed(1) : 'Not Yet Measured'}
                  </b>
                </button>
              );
            })}
          </section>
          <div className="arena-switch stats-quick">
            <button
              type="button"
              className="stats-seat-key"
              aria-expanded={reviewOpen}
              onClick={() => setReviewOpen((v) => !v)}
            >
              Review Hands By Position
            </button>
          </div>
        </>
      )}
      {reviewOpen && (full?.positions?.length ?? 0) > 0 && (
        <section
          className="stats-workbench-surface stats-position-records"
          aria-label="Review Hands By Position"
        >
          <h3>Review Hands By Position</h3>
          <div className="stats-position-evidence">
            {(full?.positions || []).map((position) => (
              <button
                type="button"
                key={position.position}
                onClick={() => openHandEvidence({ position: position.position })}
              >
                <strong>{position.position}</strong>
                <span>{position.hands_played.toLocaleString()} Hands</span>
              </button>
            ))}
          </div>
        </section>
      )}
      {moreStats && (
        <section className="arena-case stats-seat-nav">
          <h2>More Stats</h2>
          <div className="arena-switch">{moreStats}</div>
        </section>
      )}
      {/* Positional shape first: a player reads the SHAPE of their game
          before they read any individual number, and a web that pinches
          at the button is a leak no table of rates makes obvious. Pure
          presentation over full.positions, which is already loaded. */}
      {full?.locked_sections?.includes('positions') ? (
        <MemberLock title="Position Stats" free={STATS_FREE_LINE}>
          Win Rate, Hands And Shape By Position Come With VIP.
        </MemberLock>
      ) : (
        <>
          <PanelBoundary name="Positional Shape" resetKey={panelResetKey}>
            <PositionalRadar positions={full?.positions} />
          </PanelBoundary>
          <PanelBoundary name="Position Win Rates" resetKey={panelResetKey}>
            <PositionWinRates
              userId={targetUserId}
              initialPositions={full?.positions}
              days={windowDays}
            />
          </PanelBoundary>
        </>
      )}
    </div>
  );
}
