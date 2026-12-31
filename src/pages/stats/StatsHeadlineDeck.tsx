import { RANGES, type FullStats, type LifetimeStats, type OverallStats } from './types';
import { ratioOrUnmeasured } from './format';
import { Suspense } from 'react';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import type { StatCategory } from './playerStatsPageModel';
import { compactChips, cutFixed } from '../../utils/format';

import { statsEvidenceWindow } from '../../lib/handHistoryDrilldown';
import { resolvedTimeZone } from '../../lib/localTime';

const HandsWonGauge = lazyWithRetry(() => import('./HandsWonGauge'));

interface Props {
  moreOpen?: boolean;
  refreshing: boolean;
  statsContract: FullStats['contract'];
  rangeKey: string;
  changeRange: (key: string) => void;
  lastUpdatedAt: number | null;
  statsDataSource: string;
  overall: OverallStats;
  lifetime: LifetimeStats;
  handsWonPct: number | null;
  privacyPresentationMode: boolean;
  category: StatCategory;
  hasData: boolean;
  servingCache: boolean;
}

const SAMPLED_SECTION_NAMES: Record<string, string> = {
  sessions: 'Session History',
  positions: 'Position Breakdown',
  variants: 'Game Mix',
  stakes: 'Stakes Breakdown',
};

/** One true sentence about what the cap still applies to, or null when nothing. */
export function sampledSectionsNotice(coverage: {
  analysis_hand_cap: number;
  analysis_sampled_sections?: string[];
}): string | null {
  const cap = coverage.analysis_hand_cap.toLocaleString();
  const sections = coverage.analysis_sampled_sections;
  if (sections === undefined) {
    return `Analysis Panels Use Your Most Recent ${cap} Hands. Headline Totals Still Include Every Hand In This Range.`;
  }
  if (sections.length === 0) return null;
  const names = sections.map((s) => SAMPLED_SECTION_NAMES[s] ?? s);
  const list =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} And ${names[names.length - 1]}`;
  return `${list} Uses Your Most Recent ${cap} Hands. Every Other Figure On This Page Includes Every Hand In This Range.`;
}

export default function StatsHeadlineDeck(props: Props) {
  const {
    refreshing,
    statsContract,
    rangeKey,
    changeRange,
    lastUpdatedAt,
    statsDataSource,
    overall,
    lifetime,
    handsWonPct,
    privacyPresentationMode,
    category,
    hasData,
    servingCache,
  } = props;
  const recordedHands = Math.max(lifetime.hands, overall.total_hands).toLocaleString();
  const zone = statsContract.scope.range_tz || resolvedTimeZone();
  const bounds = statsEvidenceWindow(
    RANGES.find((r) => r.key === rangeKey)?.days ?? null,
    zone,
    statsContract.generated_at
  );
  const fmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: zone });
  const period =
    bounds.from && bounds.to
      ? fmt.format(new Date(bounds.from)) + ' - ' + fmt.format(Date.parse(bounds.to) - 1)
      : 'All Time';
  return (
    <>
      {/* ── COMMAND DECK ─────────────────────────────────────────────────────
      The hero's eyebrow, giant title, paragraph and dossier art moved behind
      the page's "?" (Dan, 2026-10-17). What stays is what a player reads or
      presses: the analysis window and the headline figures. */}
      <section className="stats-command-deck" aria-labelledby="stats-page-title">
        <div className="stats-command-copy">
          {/* Analysis range. Everything below is computed over this window. */}
          <div className="stats-range-control">
            <div className="stats-range-row" role="group" aria-label="Analysis Range">
              {RANGES.map((r) => (
                <button
                  key={r.key}
                  className={rangeKey === r.key ? 'active' : ''}
                  aria-pressed={rangeKey === r.key}
                  onClick={() => changeRange(r.key)}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <div className="stats-window-meta">
              <span>{period}</span>
              <span>
                {lastUpdatedAt && (
                  <time
                    className="stats-last-updated"
                    dateTime={new Date(lastUpdatedAt).toISOString()}
                  >
                    Updated{' '}
                    {new Date(lastUpdatedAt).toLocaleTimeString('en-US', {
                      hour: 'numeric',
                      minute: '2-digit',
                    })}{' '}
                    · {statsDataSource !== 'live' ? statsDataSource + ' · ' : ''}
                  </time>
                )}{' '}
                <span
                  className={`stats-range-status ${refreshing ? 'is-refreshing' : ''}`}
                  role="status"
                >
                  {refreshing
                    ? 'Updating'
                    : !statsContract.valid
                      ? 'Unavailable'
                      : statsContract.quality.live_tail_included
                        ? 'Live'
                        : 'Snapshot'}
                </span>
              </span>
            </div>
          </div>
        </div>

        {!privacyPresentationMode && (
          <>
            <div className="stats-hero" role="group" aria-label="Headline Performance">
              <div className="hero-stats">
                <div className="hero-stat">
                  {/* max() prints the ALL-TIME count when it is larger, on a range-scoped
              page: say so (2026-09-20). */}
                  <span className="hero-stat-label">
                    {lifetime.hands > overall.total_hands ? 'Recorded Hands' : 'Hands'}
                  </span>
                  <span className="hero-stat-value cyan" data-long={recordedHands.length > 8}>
                    {recordedHands}
                  </span>
                  {lifetime.hands > overall.total_hands && (
                    <span className="hero-stat-sub">
                      {overall.total_hands.toLocaleString()} Analysed
                    </span>
                  )}
                </div>
                <div className="hero-stat">
                  <span className="hero-stat-label" title="Big Blinds Per 100 Hands">
                    BB/100
                  </span>
                  <span
                    data-long={!overall.cash_hands || Math.abs(overall.bb_per_100) >= 10000}
                    className={
                      'hero-stat-value' +
                      (!overall.cash_hands
                        ? ''
                        : overall.bb_per_100 >= 0
                          ? ' positive'
                          : ' negative')
                    }
                  >
                    {ratioOrUnmeasured(
                      overall.bb_per_100,
                      overall.cash_hands,
                      (v) => (v > 0 ? '+' : '') + cutFixed(v, 1)
                    )}
                  </span>
                </div>
                <div className="hero-stat">
                  <span className="hero-stat-label">Hours</span>
                  <span
                    className="hero-stat-value"
                    data-long={
                      !statsContract.quality.metric_availability.hours_played ||
                      overall.hours_played >= 1000000
                    }
                  >
                    {statsContract.quality.metric_availability.hours_played === false
                      ? 'Not Yet Measured'
                      : cutFixed(overall.hours_played, 1)}
                  </span>
                </div>
              </div>
              <details id="stats-figures" className="stats-secondary" hidden={!props.moreOpen}>
                <summary>More Performance Figures</summary>
                {props.moreOpen && (
                  <Suspense fallback={<span role="status">Loading Hands Won...</span>}>
                    <HandsWonGauge handsWonPct={overall.total_hands > 0 ? handsWonPct : null} />
                  </Suspense>
                )}
                <div className="hero-stat">
                  <span className="hero-stat-label">
                    {rangeKey === 'all' && !overall.hands_capped ? 'Profit' : 'Analysis Result'}
                  </span>
                  <span
                    className={`hero-stat-value ${overall.total_profit >= 0 ? 'positive' : 'negative'}`}
                  >
                    {overall.total_profit >= 0 ? '+' : ''}
                    {compactChips(overall.total_profit)}
                  </span>
                </div>
              </details>
            </div>
          </>
        )}
      </section>

      {privacyPresentationMode && category !== 'workspace' && (
        <div className="stats-notice stats-notice-warn" role="status">
          Presentation Mode Is On. Private Stats Values And Artifacts Are Hidden.
        </div>
      )}

      {/* Analysis-window and staleness notices: never present a truncated or
      stale figure as though it were a current lifetime total. */}
      <div className="stats-notice-deck" aria-live="polite">
        {/* WHAT IS SAMPLED, EXACTLY (2026-11-04). Since the breakdowns by
            position, game and stake cover every hand in the range, the old
            blanket "analysis panels use your most recent 750 hands" was
            wrong for most of the page. The payload names what still samples;
            an older payload (no list) still gets the blanket wording. */}
        {hasData &&
          statsContract.coverage.analysis_hands_capped &&
          sampledSectionsNotice(statsContract.coverage) && (
            <div className="stats-notice">{sampledSectionsNotice(statsContract.coverage)}</div>
          )}
        {hasData && overall.hands_capped && (
          <div className="stats-notice">
            Based On Your Most Recent {overall.hand_cap.toLocaleString()} Hands
            {rangeKey !== 'all' ? ' In This Range' : ''}.
          </div>
        )}
        {/* Small samples: bb/100 swings wildly over a few hundred hands, and a
      confident-looking number invites the wrong conclusion. */}
        {/* indexed_complete is parsed by normalizeFull and was read nowhere. A
      player whose backfill is incomplete saw a confident lifetime figure
      that would change tomorrow, on a page whose whole design rule is
      "never present a truncated figure as a lifetime total". */}
        {hasData && !lifetime.indexed_complete && (
          <div className="stats-notice">
            Mode-Specific Totals Cover Recorded Hands With Known Game Type. Older Unclassified
            Totals Are Excluded.
          </div>
        )}
        {hasData && overall.cash_hands > 0 && overall.cash_hands < 1000 && (
          <div className="stats-notice">
            {overall.cash_hands.toLocaleString()} Cash Hands Is A Small Sample - Win Rate Is Not Yet
            Meaningful.
          </div>
        )}
        {/* The money source is measured per payload now (see the v2 RPC): the
        engine's own settlement row is used wherever one exists, and the
        action reconstruction only for the hands that predate it. Say which,
        with the count, rather than a blanket warning on every load. */}
        {hasData &&
          overall.cash_hands > 0 &&
          !statsContract.quality.cash_money_exact &&
          statsContract.quality.cash_money_source === 'mixed' && (
            <div className="stats-notice">
              {statsContract.quality.exact_cash_hands.toLocaleString()} Of{' '}
              {overall.cash_hands.toLocaleString()} Cash Hands Use The Engine's Exact Settlement.
              The Rest Are Reconstructed From Recorded Actions.
            </div>
          )}
        {hasData &&
          overall.cash_hands > 0 &&
          statsContract.quality.cash_money_source === 'reconstructed_actions' && (
            <div className="stats-notice stats-notice-warn">
              Cash Result And BB/100 Hands Are Reconstructed From Recorded Actions For This Window.
              No Exact Settlement Rows Exist For These Hands Yet.
            </div>
          )}
        {hasData &&
          !statsContract.quality.live_tail_included &&
          statsContract.coverage.rollup_covered_through && (
            <div className="stats-notice">
              Snapshot Includes Recorded Hands Through{' '}
              {new Date(statsContract.coverage.rollup_covered_through).toLocaleString('en-US', {
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })}
              . Newer Hands Appear After The Next Stats Rollup.
            </div>
          )}
        {servingCache && (
          <div className="stats-notice stats-notice-warn">
            Showing Your Last Loaded Stats - The Refresh Did Not Go Through.
          </div>
        )}
      </div>
    </>
  );
}
