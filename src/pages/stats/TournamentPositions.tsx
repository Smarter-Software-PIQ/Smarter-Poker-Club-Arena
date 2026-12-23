/** The tournament positions table, or the members only panel when the server withheld it. */
import StatsLock from './StatsLock';
import { ratioOrUnmeasured } from './format';
import type { FullStats } from './types';

const percent = (v: number) => `${v.toFixed(1)}%`;

export default function TournamentPositions({ full }: { full: FullStats }) {
  return (
    <>
      {full.overall.locked && <StatsLock tab="tournament" />}
      {full.positions.length > 0 && (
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
                {full.positions.map((row) => (
                  <tr key={row.position}>
                    <th scope="row">{row.position}</th>
                    <td>{row.hands_played.toLocaleString()}</td>
                    <td>
                      {ratioOrUnmeasured(
                        (row.vpip_count / row.hands_played) * 100,
                        row.hands_played,
                        percent
                      )}
                    </td>
                    <td>
                      {ratioOrUnmeasured(
                        (row.pfr_count / row.hands_played) * 100,
                        row.hands_played,
                        percent
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {full.contract.coverage.analysis_hands_capped &&
            (full.contract.coverage.analysis_sampled_sections === undefined ||
              full.contract.coverage.analysis_sampled_sections.includes('positions')) && (
              <p className="stats-notice">
                Based On The Most Recent {full.contract.coverage.analysis_hand_cap.toLocaleString()}{' '}
                Hands.
              </p>
            )}
        </section>
      )}
    </>
  );
}
