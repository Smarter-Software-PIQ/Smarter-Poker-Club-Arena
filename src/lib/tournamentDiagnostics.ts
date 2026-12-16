/**
 * First-party tournament UX & clock-skew diagnostics.
 *
 * Uses the existing single-tab BusEventLogger sink (wired at startup, mirroring
 * src/lib/share.ts) and the first-party client warning sink — zero third-party
 * telemetry SDKs, zero PII, and never throws into gameplay or purchase flows.
 */
import { clockOffsetMs } from '../utils/serverClock';
import { reportClientWarning } from '../utils/errorReporter';

export type AddOnFunnelStage =
  | 'cta_shown'
  | 'clicked'
  | 'completed'
  | 'rejected'
  | 'declined'
  | 'topup_clicked';

export type ClockSkewSource = 'hud' | 'break' | 'addon';

export type ClockOffsetBucket =
  | 'synced_lt_500ms'
  | 'minor_500ms_2s'
  | 'moderate_2s_10s'
  | 'large_10s_60s'
  | 'extreme_gt_60s';

export type TournamentDiagnosticAlertCode =
  | 'addon_rejected_burst'
  | 'clock_skew_extreme'
  | 'standings_read_failure_burst';

export interface TournamentDiagnosticsRollup {
  funnelCounts: Record<AddOnFunnelStage, number>;
  skewBuckets: Record<ClockOffsetBucket, number>;
  standingsFailures: number;
  alertsEmitted: TournamentDiagnosticAlertCode[];
}

type DiagnosticSink = (eventType: string, payload: Record<string, unknown>) => void;

const ADDON_REJECTED_ALERT_THRESHOLD = 3;
const STANDINGS_FAILURE_ALERT_THRESHOLD = 3;

let diagnosticSink: DiagnosticSink | null = null;
const reportedSkewSources = new Set<ClockSkewSource>();
const emittedAlerts = new Set<TournamentDiagnosticAlertCode>();

function createEmptyFunnelCounts(): Record<AddOnFunnelStage, number> {
  return {
    cta_shown: 0,
    clicked: 0,
    completed: 0,
    rejected: 0,
    declined: 0,
    topup_clicked: 0,
  };
}

function createEmptySkewBuckets(): Record<ClockOffsetBucket, number> {
  return {
    synced_lt_500ms: 0,
    minor_500ms_2s: 0,
    moderate_2s_10s: 0,
    large_10s_60s: 0,
    extreme_gt_60s: 0,
  };
}

let funnelCounts = createEmptyFunnelCounts();
let skewBuckets = createEmptySkewBuckets();
let standingsFailures = 0;

function emitDiagnosticAlertOnce(
  code: TournamentDiagnosticAlertCode,
  detail: Record<string, unknown>
): void {
  if (emittedAlerts.has(code)) return;
  emittedAlerts.add(code);
  try {
    diagnosticSink?.('TOURNAMENT_DIAGNOSTIC_ALERT', {
      code,
      ...detail,
    });
    reportClientWarning(
      `Tournament diagnostic threshold crossed: ${code}`,
      'TournamentDiagnostics',
      {
        code,
        ...detail,
      }
    );
  } catch {
    /* Alert recording must never disrupt player actions. */
  }
}

export function setTournamentDiagnosticSink(sink: DiagnosticSink | null): void {
  diagnosticSink = sink;
}

export function bucketClockOffsetMs(offsetMs: number): ClockOffsetBucket {
  const abs = Number.isFinite(offsetMs) ? Math.abs(offsetMs) : 0;
  if (abs < 500) return 'synced_lt_500ms';
  if (abs < 2_000) return 'minor_500ms_2s';
  if (abs < 10_000) return 'moderate_2s_10s';
  if (abs < 60_000) return 'large_10s_60s';
  return 'extreme_gt_60s';
}

export function recordAddOnFunnelEvent(
  stage: AddOnFunnelStage,
  meta: {
    tournamentId?: string | null;
    reason?: string | null;
    arenaAsset?: 'chips' | 'diamonds' | null;
  } = {}
): void {
  try {
    funnelCounts[stage] = (funnelCounts[stage] ?? 0) + 1;
    const offset = clockOffsetMs();
    diagnosticSink?.('TOURNAMENT_ADDON_FUNNEL', {
      stage,
      tournamentId: meta.tournamentId ?? null,
      reason: meta.reason ?? null,
      arenaAsset: meta.arenaAsset ?? null,
      clockOffsetMs: Number.isFinite(offset) ? Math.round(offset) : 0,
      clockOffsetBucket: bucketClockOffsetMs(offset),
    });
    if (stage === 'rejected' && funnelCounts.rejected >= ADDON_REJECTED_ALERT_THRESHOLD) {
      emitDiagnosticAlertOnce('addon_rejected_burst', {
        rejectedCount: funnelCounts.rejected,
        lastReason: meta.reason ?? null,
      });
    }
  } catch {
    /* Diagnostics must never disrupt player actions. */
  }
}

export function recordClockSkewSample(source: ClockSkewSource): void {
  try {
    if (reportedSkewSources.has(source)) return;
    const offset = clockOffsetMs();
    if (!Number.isFinite(offset) || Math.abs(offset) < 2_000) return;
    reportedSkewSources.add(source);
    const offsetBucket = bucketClockOffsetMs(offset);
    skewBuckets[offsetBucket] = (skewBuckets[offsetBucket] ?? 0) + 1;
    diagnosticSink?.('TOURNAMENT_CLOCK_SKEW', {
      source,
      offsetMs: Math.round(offset),
      offsetBucket,
    });
    reportClientWarning(
      'Client clock offset detected during tournament countdown.',
      'TournamentClockSkew',
      {
        source,
        offsetMs: Math.round(offset),
        offsetBucket,
      }
    );
    if (offsetBucket === 'extreme_gt_60s') {
      emitDiagnosticAlertOnce('clock_skew_extreme', {
        source,
        offsetBucket,
        offsetMs: Math.round(offset),
      });
    }
  } catch {
    /* Diagnostics must never disrupt countdown rendering. */
  }
}

export function recordTournamentStandingsReadFailure(
  source: 'hud' | 'break',
  tournamentId?: string | null
): void {
  try {
    standingsFailures += 1;
    if (standingsFailures >= STANDINGS_FAILURE_ALERT_THRESHOLD) {
      emitDiagnosticAlertOnce('standings_read_failure_burst', {
        source,
        tournamentId: tournamentId ?? null,
        failureCount: standingsFailures,
      });
    }
  } catch {
    /* Diagnostics must never disrupt standings fallback. */
  }
}

export function getTournamentDiagnosticsRollup(): TournamentDiagnosticsRollup {
  return {
    funnelCounts: { ...funnelCounts },
    skewBuckets: { ...skewBuckets },
    standingsFailures,
    alertsEmitted: Array.from(emittedAlerts),
  };
}

export function __resetTournamentDiagnosticsForTests(): void {
  diagnosticSink = null;
  reportedSkewSources.clear();
  emittedAlerts.clear();
  funnelCounts = createEmptyFunnelCounts();
  skewBuckets = createEmptySkewBuckets();
  standingsFailures = 0;
}
