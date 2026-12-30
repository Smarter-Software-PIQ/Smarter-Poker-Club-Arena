import { RiverControlButton } from './RiverControlButton';
import { DEGRADED_FPS_THRESHOLD } from '../../presentation/cardPresentation/frameSampler';
import { riverSessionSnapshot } from '../../presentation/cardPresentation/riverMonitoring';
import './EngineDashboard.css';

// Run in a staff member's authenticated PostHog SQL workspace. Never ship
// a project read token to a game client or aggregate by a player identifier.
const fleetQuery = `SELECT
  properties.platform AS viewport,
  countIf(properties.signal = 'opportunity') AS opportunities,
  countIf(properties.signal = 'overlay_missing') AS missing,
  countIf(properties.signal = 'overlay_failed') AS failures,
  countIf(properties.signal = 'premature_face') AS early_faces,
  countIf(properties.outcome = 'manual') AS manual_opens,
  countIf(properties.outcome = 'auto') AS automatic_opens,
  countIf(properties.outcome = 'interrupted') AS interruptions,
  avgIf(properties.elapsed_ms, properties.outcome = 'manual') AS mean_manual_ms,
  maxIf(properties.timer_lag_ms, properties.outcome = 'auto') AS max_auto_lag_ms,
  countIf(properties.fps IS NOT NULL) AS samples,
  countIf(properties.fps IS NOT NULL AND properties.fps < ${DEGRADED_FPS_THRESHOLD}) AS slow_samples,
  sum(properties.dropped_frames) AS dropped_frames
FROM events
WHERE timestamp > now() - INTERVAL 7 DAY
  AND event IN ('card_presentation_river_signal', 'card_presentation_river_window')
  AND properties.platform IN ('mobile', 'tablet', 'desktop')
GROUP BY viewport
ORDER BY viewport`;

function ms(value: number | null) {
  return value !== null && Number.isFinite(value) ? Math.round(value) + ' ms' : '--';
}

// The guarded dashboard's existing refresh and regular render read both
// snapshots. No polling, storage, or extra network requests at the table.
export function RiverDiagnosticsPanel() {
  const stats = riverSessionSnapshot();
  const gaps = typeof window !== 'undefined' ? window.__caHandGapRum?.snapshot() : undefined;
  const metrics = [
    ['Eligible Peels', stats.opportunity],
    ['Manual Reveals', stats.manual],
    ['Automatic Reveals', stats.auto],
    ['Interrupted Windows', stats.interrupted],
    ['Average Manual Reveal', ms(stats.manual ? stats.manualMs / stats.manual : null)],
    ['Maximum Auto Lag', ms(stats.auto ? stats.worstLagMs : null)],
    ['Missing Overlays', stats.overlay_missing],
    ['Failed Overlays', stats.overlay_failed],
    ['Early Faces Detected', stats.premature_face],
    ['Dropped Frames', stats.frameSamples ? stats.droppedFrames : '--'],
    [
      'Samples Below ' + DEGRADED_FPS_THRESHOLD + ' FPS',
      stats.frameSamples ? stats.slowSamples + ' / ' + stats.frameSamples : '--',
    ],
  ] as const;

  return (
    <section className="engine-card" aria-label="River Peel Diagnostics" style={{ marginTop: 24 }}>
      <div className="card-header">
        <h3>River Peel Diagnostics</h3>
      </div>
      <RiverControlButton />
      <p className="card-desc">
        This Tab Since Page Load. Refresh Telemetry To Read New Samples. A Dash Means No
        Measurement.
      </p>
      <dl
        className="card-metrics"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 135px), 1fr))' }}
      >
        {metrics.map(([name, value]) => (
          <div key={name} className="metric">
            <dt className="label">{name}</dt>
            <dd className="value" style={{ margin: 0 }}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <h4 className="inspector-section-title">Time To Next Deal · All Hands In This Tab</h4>
      {gaps ? (
        <ul className="inspector-events">
          {(
            ['cash:mobile', 'cash:desktop', 'tournament:mobile', 'tournament:desktop'] as const
          ).map((key) => {
            const { p95, count } = gaps[key]?.completeToStart ?? { p95: null, count: 0 };
            const [mode, screen] = key.split(':');
            return (
              <li key={key} style={{ textTransform: 'capitalize' }}>
                {mode} · {screen} · P95 {ms(p95)} ({count})
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="card-desc">No Hand Timing Samples Yet.</p>
      )}
      <details style={{ marginTop: 16 }}>
        <summary style={{ cursor: 'pointer', minHeight: 44 }}>
          Fleet Query · Last Seven Days
        </summary>
        <p className="card-desc">
          Run In PostHog SQL For Reported Peels By Screen Size. Only Sessions With Analytics Enabled
          Contribute.
        </p>
        <pre className="inspector-handoff" style={{ userSelect: 'text' }}>
          {fleetQuery}
        </pre>
      </details>
    </section>
  );
}
