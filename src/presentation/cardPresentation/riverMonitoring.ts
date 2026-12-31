import { capture } from '../../lib/analytics';
import { DEGRADED_FPS_THRESHOLD, type FrameSample } from './frameSampler';
import { detectPlatform } from './resolveProfile';
import type { CardPresentationPlatform } from './types';

export interface RiverWindow {
  readonly budgetMs: number;
  readonly wallStart: number;
  sample?: FrameSample;
  outcome?: 'manual' | 'auto';
  openedMs?: number;
}

const signals = ['opportunity', 'overlay_failed', 'overlay_missing', 'premature_face'] as const;
type RiverSignal = (typeof signals)[number];

// Fixed-size counters live only for this page load. We retain no event log,
// timing sequence, identifiers, cards or references to the presentation.
const totals = {
  opportunity: 0,
  overlay_failed: 0,
  overlay_missing: 0,
  premature_face: 0,
  manual: 0,
  auto: 0,
  interrupted: 0,
  manualMs: 0,
  worstLagMs: 0,
  frameSamples: 0,
  slowSamples: 0,
  droppedFrames: 0,
};

export function riverSessionSnapshot() {
  return { ...totals };
}

function knownPlatform(platform: CardPresentationPlatform) {
  return platform === 'desktop' || platform === 'tablet' || platform === 'mobile';
}

export function reportRiverSignal(signal: RiverSignal, platform = detectPlatform()): void {
  if (!signals.includes(signal) || !knownPlatform(platform)) return;
  totals[signal]++;
  try {
    capture('card_presentation_river_signal', { platform, signal });
  } catch {
    // The original card must still open if analytics is unavailable.
  }
}

/** No keys, cards, seats, free-form cancellation reasons or hand identifiers. */
export function reportRiverWindow(
  window: RiverWindow,
  platform: CardPresentationPlatform,
  elapsedMs: number
): void {
  const { sample, budgetMs, openedMs } = window;
  const outcome = window.outcome ?? 'interrupted';
  const elapsed = Math.max(0, Math.round(openedMs ?? elapsedMs));
  if (
    !knownPlatform(platform) ||
    !Number.isFinite(elapsed) ||
    !Number.isFinite(budgetMs) ||
    (outcome !== 'manual' && outcome !== 'auto' && outcome !== 'interrupted')
  )
    return;
  const lag = outcome === 'auto' ? Math.max(0, elapsed - budgetMs) : undefined;
  totals[outcome]++;
  if (outcome === 'manual') totals.manualMs += elapsed;
  if (lag !== undefined) totals.worstLagMs = Math.max(totals.worstLagMs, lag);
  const measured =
    sample && Number.isFinite(sample.fps) && Number.isFinite(sample.droppedFrames)
      ? sample
      : undefined;
  if (measured) {
    totals.frameSamples++;
    if (measured.fps < DEGRADED_FPS_THRESHOLD) totals.slowSamples++;
    totals.droppedFrames += measured.droppedFrames;
  }
  try {
    capture('card_presentation_river_window', {
      platform,
      outcome,
      budget_ms: budgetMs,
      elapsed_ms: elapsed,
      timer_lag_ms: lag,
      interrupted_before_deadline: outcome === 'interrupted' && elapsed < budgetMs,
      fps: measured ? Math.round(measured.fps) : undefined,
      dropped_frames: measured?.droppedFrames,
    });
  } catch {
    // Analytics must never keep a card face down.
  }
}
