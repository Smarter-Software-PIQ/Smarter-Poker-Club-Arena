import { useId, useState, type ReactNode } from 'react';
import { localDateFromYmd } from '../../lib/localTime';
import { compactChips, cutFixed } from '../../utils/format';
import { sumChips } from '../../utils/cashierAmount';
import type { StatsScope } from '../../services/statsScope';
import type { FullStats } from './types';
import { NOT_YET_MEASURED } from './format';

const shortDate = (value: Date) =>
  value.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/** Session history may be unavailable or capped. Use the complete daily cash
 * series in that case, and identify the different grouping in the title. */
export function StatsTrend({
  full,
  rangeLabel,
  scope,
}: {
  full: FullStats;
  rangeLabel: string;
  scope: StatsScope;
}) {
  const fill = useId();
  const { coverage, quality } = full.contract;
  const sampled =
    coverage.analysis_hands_capped &&
    (coverage.analysis_sampled_sections?.includes('sessions') ?? true);
  const sessions =
    quality.section_availability.sessions &&
    full.sessions.length > 0 &&
    (!sampled || full.daily.length === 0);
  const rows = sessions
    ? full.sessions.map((s) => ({ date: new Date(s.ended), profit: s.profit_loss }))
    : full.daily.map((d) => ({ date: localDateFromYmd(d.date), profit: d.profit }));
  if (!rows.length) return null;
  rows.sort((a, b) => a.date.getTime() - b.date.getTime());
  let balance = 0;
  const values = rows.map((r) => (balance = sumChips([balance, r.profit])));
  let low = 0,
    high = 0;
  for (const value of values) {
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  const y = (v: number) => (high === low ? 53 : 92 - (82 * (v - low)) / (high - low));
  const points = values.map(
    (v, i) => `${(1 + (328 * (i + 1)) / values.length).toFixed(1)} ${y(v).toFixed(1)}`
  );
  const line = `M1 ${y(0)} L${points.join(' ')}`;
  const net = (balance > 0 ? '+' : '') + compactChips(balance);
  const unit = scope === 'diamonds' ? 'Net Diamonds' : 'Net Chips';
  return (
    <section className="arena-case stats-trend">
      <h2>
        {sessions ? 'Cumulative Session P/L' : 'Cumulative Daily P/L'}
        <small>{sessions && sampled ? 'Recent Sessions' : rangeLabel}</small>
      </h2>
      <div className="stats-trend-value">
        {unit}
        <strong data-loss={balance < 0}>{net}</strong>
      </div>
      <svg
        viewBox="0 0 335 108"
        preserveAspectRatio="none"
        role="img"
        aria-label={`${unit} ${net} · ${rows.length} ${sessions ? 'Session' : 'Day'}${rows.length === 1 ? '' : 's'}`}
      >
        <defs>
          <linearGradient id={fill} x2="0" y2="1">
            <stop stopColor="#218ffa" stopOpacity=".52" />
            <stop offset="1" stopColor="#218ffa" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path stroke="#29425c" fill="none" d="M0 14H335M0 53H335M0 92H335" strokeDasharray="3 4" />
        <path fill={`url(#${fill})`} d={line + ' V108H1Z'} />
        <path
          d={line}
          stroke="#62dafa"
          strokeWidth="2.6"
          fill="none"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        <circle cx="329" cy={y(balance)} r="4" fill="#74dfff" stroke="#fff" />
      </svg>
      <div className="stats-trend-value">
        <span>{shortDate(rows[0].date)}</span>
        {rows.length > 2 && <span>{shortDate(rows[Math.floor((rows.length - 1) / 2)].date)}</span>}
        {rows.length > 1 && <span>{shortDate(rows[rows.length - 1].date)}</span>}
      </div>
    </section>
  );
}

export function CoreRates({ full }: { full: FullStats }) {
  const {
    overall: o,
    contract: {
      quality: { metric_availability: metrics },
    },
  } = full;
  const rates: [string, number | null][] = [
    ['VPIP', o.total_hands ? o.vpip : null],
    ['Preflop Raise', o.total_hands ? o.pfr : null],
    [
      '3-Bet',
      metrics.three_bet_percent && metrics.three_bet_opportunities !== 0
        ? o.three_bet_percent
        : null,
    ],
  ];
  return (
    <section className="arena-case stats-core">
      <h2>
        Core Tendencies<small>{o.total_hands.toLocaleString()} Hands</small>
      </h2>
      {rates.map(([name, rate]) => (
        <div className="stats-core-rate" key={name}>
          <div>
            {name}
            <b>{rate === null ? NOT_YET_MEASURED : cutFixed(100 * rate, 1) + '%'}</b>
          </div>
          <div aria-hidden="true">
            <i style={{ width: (rate ?? 0) * 100 + '%' }} />
          </div>
        </div>
      ))}
    </section>
  );
}

/** The interactive chart and its actions are not needed in the printed dossier. */
export default function TrendPanel({
  full,
  scope,
  rangeLabel,
  sessionPanel,
  onAnalysis,
}: {
  full: FullStats;
  scope: StatsScope;
  rangeLabel: string;
  sessionPanel?: ReactNode;
  onAnalysis?: () => void;
}) {
  const [sessionsOpen, setSessionsOpen] = useState(false);
  return (
    <>
      <StatsTrend full={full} scope={scope} rangeLabel={rangeLabel} />
      <CoreRates full={full} />
      <div className="arena-switch stats-quick">
        {sessionPanel && (
          <button
            type="button"
            aria-expanded={sessionsOpen}
            onClick={() => setSessionsOpen((s) => !s)}
          >
            {sessionsOpen ? 'Hide Sessions' : 'View Sessions'}
          </button>
        )}
        {onAnalysis && (
          <button type="button" onClick={onAnalysis}>
            Analysis
          </button>
        )}
      </div>
      {sessionsOpen && sessionPanel}
    </>
  );
}
