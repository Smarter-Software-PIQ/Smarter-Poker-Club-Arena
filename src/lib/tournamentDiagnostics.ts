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

type DiagnosticSink = (eventType: string, payload: Record<string, unknown>) => void;

let diagnosticSink: DiagnosticSink | null = null;
const reportedSkewSources = new Set<ClockSkewSource>();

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
    const offset = clockOffsetMs();
    diagnosticSink?.('TOURNAMENT_ADDON_FUNNEL', {
      stage,
      tournamentId: meta.tournamentId ?? null,
      reason: meta.reason ?? null,
      arenaAsset: meta.arenaAsset ?? null,
      clockOffsetMs: Number.isFinite(offset) ? Math.round(offset) : 0,
      clockOffsetBucket: bucketClockOffsetMs(offset),
    });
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
  } catch {
    /* Diagnostics must never disrupt countdown rendering. */
  }
}

export function __resetTournamentDiagnosticsForTests(): void {
  diagnosticSink = null;
  reportedSkewSources.clear();
}
