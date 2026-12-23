/**
 * The Performance tab of the Player Stats page (Stats Page Programme phase 2).
 *
 * One lazy chunk per tab. The page keeps the data, the range, the realtime
 * subscription and the header; this file is the markup that used to sit
 * inline in PlayerStatsPage.tsx under `showTab('performance')`, moved verbatim so
 * that a visitor to the default tab downloads only the default tab. The
 * conditions that gate the tab (`showTab`, `hasData`, `isOwnProfile`) stay in
 * the page, where `printing` can override them for the dossier.
 */
import './StatsReadouts.css';
import StatsJump from './StatsJump';
import { Suspense } from 'react';
import PanelBoundary from '../../components/stats/PanelBoundary';
import { CHIP_STATS, type StatsClubId, type StatsScope } from '../../services/statsScope';
import { StatRow } from './StatRow';
import MemberLock from '../../components/vip/MemberLock';
import {
  NOT_YET_MEASURED,
  STATS_FREE_LINE,
  WITH_VIP,
  ratioOrUnmeasured,
  aggressionFactorLabel,
} from './format';
import type { OverallStats } from './types';
import type { StatsMetricAvailabilityContract } from '../../services/statsContract';
import { formatRateEvidence, formatSampleEvidence } from './binomialConfidence';
import type { CashOpportunityStats } from '../../services/StatsFactsService';
import type { CashEvidenceMetric } from '../../components/stats/CashIntelligencePanel';
import { compactChips } from '../../utils/format';
import { lazyWithRetry } from '../../utils/lazyWithRetry';

const EVLuckChart = lazyWithRetry(() => import('../../components/stats/EVLuckChart'));
const CashIntelligencePanel = lazyWithRetry(
  () => import('../../components/stats/CashIntelligencePanel')
);

export interface PerformanceTabProps {
  /** The asset the page reads: chips, or Diamonds in the Diamond Arena. */
  scope?: StatsScope;
  clubId?: StatsClubId;
  metricAvailability: StatsMetricAvailabilityContract;
  overall: OverallStats;
  /** Display-ready, including the `%`, or Not Yet Measured (the page formats it). */
  showdownWinRate: string;
  isOwnProfile: boolean;
  panelResetKey: string;
  targetUserId: string | undefined;
  windowDays: number | null;
  printing: boolean;
  cashOpportunityStats?: CashOpportunityStats | null;
  cashOpportunityLoading?: boolean;
  cashOpportunityError?: string | null;
  onRetryCashOpportunities?: () => void;
  onOpenCashEvidence?: (metric: CashEvidenceMetric) => void;
  /** The server withheld the play rates and opportunity counts (`locked_sections`). */
  ratesLocked?: boolean;
}

export default function PerformanceTab({
  scope = CHIP_STATS,
  clubId = null,
  metricAvailability,
  overall,
  showdownWinRate,
  isOwnProfile,
  panelResetKey,
  targetUserId,
  windowDays,
  printing,
  cashOpportunityStats = null,
  cashOpportunityLoading = false,
  cashOpportunityError = null,
  onRetryCashOpportunities,
  onOpenCashEvidence,
  ratesLocked = false,
}: PerformanceTabProps) {
  const exactThreeBet = cashOpportunityStats?.opportunities.three_bet;
  const exactCbet = cashOpportunityStats?.opportunities.cbet_flop;
  const threeBetMeasured = Boolean(exactThreeBet && exactThreeBet.opportunities > 0);
  const cbetMeasured = Boolean(exactCbet && exactCbet.opportunities > 0);
  return (
    <div className="stats-workbench stats-readouts">
      <StatsJump
        links={[
          ['Preflop', '[aria-label="Preflop"]'],
          ['Postflop', '[aria-label="Postflop"]'],
          ['Results', '[aria-label="Results"]'],
        ]}
      />
      {/* Preflop */}
      <section className="stats-workbench-surface stats-rate-report" aria-label="Preflop">
        <div className="stats-section-header">
          <h3>Preflop</h3>
        </div>
        {/* STATS CONTRACT TRUTH (2026-09-20): every grid on this tab mixes
            cash-only money with counts over every hand, so each row carries
            its scope, and an empty sample says Not Yet Measured. */}
        <div className="stats-rate-grid">
          <StatRow
            label="VPIP"
            value={ratioOrUnmeasured(
              overall.vpip,
              overall.total_hands,
              (v) => `${(v * 100).toFixed(1)}%`
            )}
            color="#c0e7ff"
            evidence={formatRateEvidence(overall.vpip, overall.total_hands)}
          />
          <StatRow
            label="PFR"
            value={ratioOrUnmeasured(
              overall.pfr,
              overall.total_hands,
              (v) => `${(v * 100).toFixed(1)}%`
            )}
            color="#c0e7ff"
            evidence={formatRateEvidence(overall.pfr, overall.total_hands)}
          />
          <StatRow
            label="3-Bet %"
            value={
              ratesLocked
                ? WITH_VIP
                : exactThreeBet
                  ? threeBetMeasured
                    ? `${((exactThreeBet.actions / exactThreeBet.opportunities) * 100).toFixed(1)}%`
                    : NOT_YET_MEASURED
                  : metricAvailability?.three_bet_percent !== true
                    ? NOT_YET_MEASURED
                    : `${(overall.three_bet_percent * 100).toFixed(1)}%`
            }
            color="#c0e7ff"
            evidence={
              ratesLocked
                ? undefined
                : formatRateEvidence(
                    exactThreeBet && threeBetMeasured
                      ? exactThreeBet.actions / exactThreeBet.opportunities
                      : overall.three_bet_percent,
                    exactThreeBet?.opportunities ?? metricAvailability?.three_bet_opportunities,
                    exactThreeBet
                      ? threeBetMeasured
                      : metricAvailability?.three_bet_percent === true
                  )
            }
          />
          <StatRow
            label="Fold To 3-Bet"
            value={
              ratesLocked
                ? WITH_VIP
                : metricAvailability?.fold_to_three_bet !== true
                  ? NOT_YET_MEASURED
                  : `${(overall.fold_to_three_bet * 100).toFixed(1)}%`
            }
            color="#c0e7ff"
            evidence={
              ratesLocked
                ? undefined
                : formatRateEvidence(
                    overall.fold_to_three_bet,
                    metricAvailability?.fold_to_three_bet_opportunities,
                    metricAvailability?.fold_to_three_bet === true
                  )
            }
          />
        </div>
      </section>
      {/* Postflop */}
      <section className="stats-workbench-surface stats-rate-report" aria-label="Postflop">
        <div className="stats-section-header">
          <h3>Postflop</h3>
        </div>
        <div className="stats-rate-grid">
          <StatRow
            label="C-Bet Flop"
            value={
              ratesLocked
                ? WITH_VIP
                : exactCbet
                  ? cbetMeasured
                    ? `${((exactCbet.actions / exactCbet.opportunities) * 100).toFixed(1)}%`
                    : NOT_YET_MEASURED
                  : metricAvailability?.cbet_flop !== true
                    ? NOT_YET_MEASURED
                    : `${(overall.cbet_flop * 100).toFixed(1)}%`
            }
            color="#c0e7ff"
            evidence={
              ratesLocked
                ? undefined
                : formatRateEvidence(
                    exactCbet && cbetMeasured
                      ? exactCbet.actions / exactCbet.opportunities
                      : overall.cbet_flop,
                    exactCbet?.opportunities ?? metricAvailability?.cbet_flop_opportunities,
                    exactCbet ? cbetMeasured : metricAvailability?.cbet_flop === true
                  )
            }
          />
          <StatRow
            label="WTSD"
            value={
              ratesLocked
                ? WITH_VIP
                : metricAvailability?.wtsd !== true
                  ? NOT_YET_MEASURED
                  : `${(overall.wtsd * 100).toFixed(1)}%`
            }
            color="#c0e7ff"
            evidence={
              ratesLocked
                ? undefined
                : formatRateEvidence(
                    overall.wtsd,
                    metricAvailability?.wtsd_opportunities,
                    metricAvailability?.wtsd === true
                  )
            }
          />
          {/* See the Overview tab: the provable empty sample is "no hands". */}
          <StatRow
            label={aggressionFactorLabel(overall.aggression_factor_basis)}
            value={
              ratesLocked
                ? WITH_VIP
                : metricAvailability?.aggression_factor !== true
                  ? NOT_YET_MEASURED
                  : ratioOrUnmeasured(overall.aggression_factor, overall.total_hands, (v) =>
                      v.toFixed(1)
                    )
            }
            color="#c0e7ff"
            evidence={
              ratesLocked
                ? undefined
                : formatSampleEvidence(
                    metricAvailability?.aggression_factor_denominator,
                    'Passive Action',
                    'Passive Actions',
                    metricAvailability?.aggression_factor === true
                  )
            }
          />
          <StatRow
            label="Showdown Win %"
            value={showdownWinRate}
            color="#c0e7ff"
            evidence={formatRateEvidence(
              overall.showdowns_won / overall.showdowns_total,
              overall.showdowns_total
            )}
          />
        </div>
      </section>
      {/* Results */}
      <section className="stats-workbench-surface stats-rate-report" aria-label="Results">
        <div className="stats-section-header">
          <h3>Results</h3>
        </div>
        <div className="stats-rate-grid">
          <StatRow
            label="Profit"
            value={compactChips(overall.total_profit)}
            color="#c0e7ff"
            highlight
          />
          <StatRow
            label="BB/100 Hands"
            value={ratioOrUnmeasured(overall.bb_per_100, overall.cash_hands, (v) => v.toFixed(1))}
            color="#c0e7ff"
            evidence={formatSampleEvidence(overall.cash_hands, 'Hand')}
          />
          <StatRow label="Total Won" value={compactChips(overall.total_winnings)} color="#c0e7ff" />
          <StatRow
            label="Total Invested"
            value={compactChips(overall.total_invested)}
            color="#c0e7ff"
          />
          <StatRow
            label="Biggest Pot Won"
            value={compactChips(overall.biggest_pot_won)}
            color="#c0e7ff"
          />
          <StatRow
            label="Biggest Hand Loss"
            value={compactChips(overall.biggest_hand_loss)}
            color="#c0e7ff"
          />
          <StatRow label="Hands Won" value={overall.hands_won.toLocaleString()} color="#c0e7ff" />
          <StatRow label="Hands Lost" value={overall.hands_lost.toLocaleString()} color="#c0e7ff" />
        </div>
      </section>
      {isOwnProfile && (
        <PanelBoundary name="EV And Luck" resetKey={panelResetKey}>
          <Suspense fallback={<div className="hand-empty hand-loading">Loading Chart...</div>}>
            <EVLuckChart
              userId={targetUserId}
              days={windowDays}
              still={printing}
              scope={scope}
              clubId={clubId}
            />
          </Suspense>
        </PanelBoundary>
      )}

      {ratesLocked && (
        <MemberLock title="Advanced Stats" free={STATS_FREE_LINE}>
          3-Bet, C-Bet, WTSD, Aggression, Steals, Squeezes And Every Street Come With VIP.
        </MemberLock>
      )}
      {isOwnProfile && !ratesLocked && (
        <PanelBoundary name="Cash Intelligence" resetKey={panelResetKey}>
          <Suspense
            fallback={<div className="hand-empty hand-loading">Loading Cash Intelligence...</div>}
          >
            <CashIntelligencePanel
              data={cashOpportunityStats}
              loading={cashOpportunityLoading}
              error={cashOpportunityError}
              onRetry={onRetryCashOpportunities}
              onOpenEvidence={onOpenCashEvidence}
            />
          </Suspense>
        </PanelBoundary>
      )}
    </div>
  );
}
