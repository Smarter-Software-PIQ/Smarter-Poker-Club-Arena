/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  FIRST-PARTY UI FRICTION ANOMALY COUNTER — zero external telemetry
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Lightweight, 100% first-party client diagnostics ring buffer for detecting
 * broken CTAs (rage-clicks with no state transition) and intrusive modals
 * force-closed reflexively during a live hand.
 *
 * Never sends data to any third-party telemetry service.
 */

export const CTA_RAGE_CLICK_THRESHOLD = 3;
export const CTA_RAGE_CLICK_WINDOW_MS = 10_000;
export const LIVE_HAND_FAST_DISMISS_MS = 1_500;
const MAX_RING_BUFFER_SIZE = 50;

export type UiFrictionAnomalyKind = 'cta_rage_click' | 'live_hand_fast_modal_dismiss';

export interface UiFrictionEvent {
  readonly kind: UiFrictionAnomalyKind;
  readonly targetId: string;
  readonly count?: number;
  readonly elapsedMs?: number;
  readonly recordedAt: number;
}

const ctaClickTimestamps = new Map<string, number[]>();
const frictionRingBuffer: UiFrictionEvent[] = [];

function pushFrictionEvent(event: UiFrictionEvent): void {
  frictionRingBuffer.push(event);
  if (frictionRingBuffer.length > MAX_RING_BUFFER_SIZE) {
    frictionRingBuffer.shift();
  }
  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn('[UIFrictionAnomaly]', event);
  }
}

/**
 * Record a user click on a CTA (`ctaId`). If the same CTA is clicked 3+ times
 * within 10s with no intervening `recordCtaSuccess(ctaId)`, emits a structured
 * first-party warning and records an anomaly in the ring buffer.
 */
export function recordCtaClick(ctaId: string, nowMs = Date.now()): UiFrictionEvent | null {
  if (!ctaId) return null;
  const cutoff = nowMs - CTA_RAGE_CLICK_WINDOW_MS;
  const existing = ctaClickTimestamps.get(ctaId) ?? [];
  const recent = existing.filter((ts) => ts >= cutoff);
  recent.push(nowMs);
  ctaClickTimestamps.set(ctaId, recent);

  if (recent.length >= CTA_RAGE_CLICK_THRESHOLD) {
    const event: UiFrictionEvent = {
      kind: 'cta_rage_click',
      targetId: ctaId,
      count: recent.length,
      recordedAt: nowMs,
    };
    pushFrictionEvent(event);
    return event;
  }
  return null;
}

/**
 * Mark that a CTA produced its expected transition, clearing its rage-click
 * counter window.
 */
export function recordCtaSuccess(ctaId: string): void {
  if (!ctaId) return;
  ctaClickTimestamps.delete(ctaId);
}

/**
 * Record when a player force-closes a modal or banner during an active live
 * hand. If dismissed within 1500ms of appearing, records a first-party friction
 * anomaly so intrusive mid-hand overlays surface immediately in diagnostics.
 */
export function recordLiveHandModalDismiss(
  modalId: string,
  elapsedMs: number,
  nowMs = Date.now()
): UiFrictionEvent | null {
  if (!modalId || !Number.isFinite(elapsedMs) || elapsedMs < 0) return null;
  if (elapsedMs > LIVE_HAND_FAST_DISMISS_MS) return null;

  const event: UiFrictionEvent = {
    kind: 'live_hand_fast_modal_dismiss',
    targetId: modalId,
    elapsedMs: Math.round(elapsedMs),
    recordedAt: nowMs,
  };
  pushFrictionEvent(event);
  return event;
}

/**
 * Read a shallow copy of the first-party friction anomaly ring buffer.
 */
export function getUiFrictionEvents(): readonly UiFrictionEvent[] {
  return [...frictionRingBuffer];
}

/** Tests only: clear click windows and ring buffer. */
export function _resetUiFrictionTrackerForTests(): void {
  ctaClickTimestamps.clear();
  frictionRingBuffer.length = 0;
}
