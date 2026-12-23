import './StatsReadouts.css';
import { StatRow } from './StatRow';
import MemberLock from '../../components/vip/MemberLock';
import { STATS_FREE_LINE, WITH_VIP, ratioOrUnmeasured, aggressionFactorLabel } from './format';
import type { FullStats, OverallStats } from './types';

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
  const ratesLocked = full?.locked_sections?.includes('play_rates') === true;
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
            value={ratioOrUnmeasured(
              overall.vpip * 100,
              overall.tourney_hands,
              (v) => `${v.toFixed(1)}%`
            )}
          />
          <StatRow
            label="PFR"
            value={ratioOrUnmeasured(
              overall.pfr * 100,
              overall.tourney_hands,
              (v) => `${v.toFixed(1)}%`
            )}
          />
          <StatRow label="Hands Won" value={overall.hands_won.toLocaleString()} />
          <StatRow label="Showdowns" value={overall.showdowns_total.toLocaleString()} />
          <StatRow
            label="3-Bet"
            value={
              ratesLocked
                ? WITH_VIP
                : ratioOrUnmeasured(
                    overall.three_bet_percent * 100,
                    full?.contract.quality.metric_availability.three_bet_opportunities ?? 0,
                    (v) => `${v.toFixed(1)}%`
                  )
            }
          />
          <StatRow
            label="Flop C-Bet"
            value={
              ratesLocked
                ? WITH_VIP
                : ratioOrUnmeasured(
                    overall.cbet_flop * 100,
                    full?.contract.quality.metric_availability.cbet_flop_opportunities ?? 0,
                    (v) => `${v.toFixed(1)}%`
                  )
            }
          />
          <StatRow
            label="WTSD"
            value={
              ratesLocked
                ? WITH_VIP
                : ratioOrUnmeasured(
                    overall.wtsd * 100,
                    full?.contract.quality.metric_availability.wtsd_opportunities ?? 0,
                    (v) => `${v.toFixed(1)}%`
                  )
            }
          />
          <StatRow
            label="Showdown Win %"
            value={ratioOrUnmeasured(
              (overall.showdowns_won / overall.showdowns_total) * 100,
              overall.showdowns_total,
              (v) => `${v.toFixed(1)}%`
            )}
          />
          <StatRow
            label={aggressionFactorLabel(overall.aggression_factor_basis)}
            value={
              ratesLocked
                ? WITH_VIP
                : ratioOrUnmeasured(
                    overall.aggression_factor,
                    full?.contract.quality.metric_availability.aggression_factor_denominator ?? 0,
                    (v) => v.toFixed(2)
                  )
            }
          />
        </div>
      </section>
      {full?.locked_sections?.includes('positions') && (
        <MemberLock title="Advanced Tournament Stats" free={STATS_FREE_LINE}>
          3-Bet, C-Bet, WTSD, Aggression And Position Stats Come With VIP.
        </MemberLock>
      )}
      {(full?.positions.length ?? 0) > 0 && (
        <section
          className="stats-workbench-surface tournament-playing"
          aria-label="Tournament Position Statistics"
        >
          <div className="stats-section-header">
            <h3>Positions</h3>
          </div>
          <div className="stats-club-table-wrap">
            <table
              className="stats-club-table tournament-positions-table"
              aria-label="Tournament Positions"
            >
              <thead>
                <tr>
                  <th>Position</th>
                  <th>Hands</th>
                  <th>VPIP</th>
                  <th>PFR</th>
                </tr>
              </thead>
              <tbody>
                {full?.positions.map((row) => (
                  <tr key={row.position}>
                    <th scope="row">{row.position}</th>
                    <td>{row.hands_played.toLocaleString()}</td>
                    <td>
                      {ratioOrUnmeasured(
                        (row.vpip_count / row.hands_played) * 100,
                        row.hands_played,
                        (v) => `${v.toFixed(1)}%`
                      )}
                    </td>
                    <td>
                      {ratioOrUnmeasured(
                        (row.pfr_count / row.hands_played) * 100,
                        row.hands_played,
                        (v) => `${v.toFixed(1)}%`
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {full?.contract.coverage.analysis_hands_capped &&
            (full.contract.coverage.analysis_sampled_sections === undefined ||
              full.contract.coverage.analysis_sampled_sections.includes('positions')) && (
              <p className="stats-notice">
                Based On The Most Recent {full.contract.coverage.analysis_hand_cap.toLocaleString()}{' '}
                Hands.
              </p>
            )}
        </section>
      )}
    </div>
  );
}
