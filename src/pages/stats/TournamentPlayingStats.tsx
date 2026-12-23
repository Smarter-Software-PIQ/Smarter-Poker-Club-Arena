import './StatsReadouts.css';
import { Suspense } from 'react';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { StatRow } from './StatRow';
import { ratioOrUnmeasured, aggressionFactorLabel } from './format';
import type { FullStats, OverallStats } from './types';

const TournamentPositions = lazyWithRetry(() => import('./TournamentPositions'));
const percent = (v: number) => `${v.toFixed(1)}%`;

export default function TournamentPlayingStats({
  overall,
  full,
  onOpenHands,
  onOpenLeakFinder,
}: {
  overall: OverallStats;
  full: FullStats | null;
  onOpenHands?: () => void;
  onOpenLeakFinder?: () => void;
}) {
  const measured = full?.contract.quality.metric_availability;
  return (
    <div className="stats-workbench stats-readouts">
      <section
        className="stats-workbench-surface tournament-playing"
        aria-label="Tournament Playing Statistics"
      >
        <div className="stats-section-header">
          <h3>Playing Statistics</h3>
        </div>
        {(onOpenHands || onOpenLeakFinder) && (
          <div className="stats-club-actions tournament-study-actions">
            {onOpenHands && (
              <button type="button" onClick={onOpenHands}>
                Review Hands
              </button>
            )}
            {onOpenLeakFinder && (
              <button type="button" onClick={onOpenLeakFinder}>
                Analyze Leaks
              </button>
            )}
          </div>
        )}
        <div className="stats-rate-grid">
          <StatRow label="Hands" value={overall.tourney_hands.toLocaleString()} />
          <StatRow
            label="VPIP"
            value={ratioOrUnmeasured(overall.vpip * 100, overall.tourney_hands, percent)}
          />
          <StatRow
            label="PFR"
            value={ratioOrUnmeasured(overall.pfr * 100, overall.tourney_hands, percent)}
          />
          <StatRow label="Hands Won" value={overall.hands_won.toLocaleString()} />
          <StatRow label="Showdowns" value={overall.showdowns_total.toLocaleString()} />
          <StatRow
            label="3-Bet"
            vip={overall.locked}
            value={ratioOrUnmeasured(
              overall.three_bet_percent * 100,
              measured?.three_bet_opportunities ?? 0,
              percent
            )}
          />
          <StatRow
            label="Flop C-Bet"
            vip={overall.locked}
            value={ratioOrUnmeasured(
              overall.cbet_flop * 100,
              measured?.cbet_flop_opportunities ?? 0,
              percent
            )}
          />
          <StatRow
            label="WTSD"
            vip={overall.locked}
            value={ratioOrUnmeasured(
              overall.wtsd * 100,
              measured?.wtsd_opportunities ?? 0,
              percent
            )}
          />
          <StatRow
            label="Showdown Win %"
            value={ratioOrUnmeasured(
              (overall.showdowns_won / overall.showdowns_total) * 100,
              overall.showdowns_total,
              percent
            )}
          />
          <StatRow
            label={aggressionFactorLabel(overall.aggression_factor_basis)}
            vip={overall.locked}
            value={ratioOrUnmeasured(
              overall.aggression_factor,
              measured?.aggression_factor_denominator ?? 0,
              (v) => v.toFixed(2)
            )}
          />
        </div>
      </section>
      {full && (
        <Suspense fallback={null}>
          <TournamentPositions full={full} />
        </Suspense>
      )}
    </div>
  );
}
