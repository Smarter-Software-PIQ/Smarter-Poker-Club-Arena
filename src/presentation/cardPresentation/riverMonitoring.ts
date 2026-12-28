import { capture } from '../../lib/analytics';
import type { FrameSample } from './frameSampler';
import type { CardPresentationPlatform } from './types';

export interface RiverWindow {
  readonly budgetMs: number;
  readonly wallStart: number;
  sample?: FrameSample;
  outcome?: 'manual' | 'auto';
  openedMs?: number;
}

/** No keys, cards, seats, free-form cancellation reasons or hand identifiers. */
export function reportRiverWindow(
  window: RiverWindow,
  platform: CardPresentationPlatform,
  elapsedMs: number
): void {
  const { sample, outcome, budgetMs, openedMs } = window;
  const elapsed = Math.max(0, Math.round(openedMs ?? elapsedMs));
  try {
    capture('card_presentation_river_window', {
      platform,
      outcome: outcome ?? 'interrupted',
      budget_ms: budgetMs,
      elapsed_ms: elapsed,
      timer_lag_ms: outcome === 'auto' ? Math.max(0, elapsed - budgetMs) : undefined,
      interrupted_before_deadline: !outcome && elapsed < budgetMs,
      fps: sample ? Math.round(sample.fps) : undefined,
      dropped_frames: sample?.droppedFrames,
    });
  } catch {
    // Analytics must never keep a card face down.
  }
}
