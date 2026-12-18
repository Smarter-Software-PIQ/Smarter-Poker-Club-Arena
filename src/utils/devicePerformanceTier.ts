/**
 * Hardware and motion-preference tiering for adaptive table rendering defaults.
 *
 * When a player has not explicitly saved an `enhanced_view` preference:
 * - Constrained mobile devices (`(pointer: coarse)` or mobile/tablet UA with
 *   `deviceMemory <= 4` or `hardwareConcurrency <= 4`) and any device with
 *   `prefers-reduced-motion: reduce` default `enhanced_view` to `false`.
 * - Desktop and high-tier devices preserve `enhanced_view = true`.
 * - Explicit user preferences always override the hardware default.
 */

export function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

export function isCoarsePointerOrMobileDevice(): boolean {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      if (window.matchMedia('(pointer: coarse)')?.matches) {
        return true;
      }
    } catch {
      /* ignore matchMedia failures in embedded webviews */
    }
  }
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) {
    return true;
  }
  if (/Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1) {
    return true;
  }
  return false;
}

export function isLowTierMobileDevice(): boolean {
  if (!isCoarsePointerOrMobileDevice() || typeof navigator === 'undefined') {
    return false;
  }
  const nav = navigator as Navigator & { deviceMemory?: number };
  const memory = nav.deviceMemory;
  if (typeof memory === 'number' && memory > 0 && memory <= 4) {
    return true;
  }
  const cores = nav.hardwareConcurrency;
  if (typeof cores === 'number' && cores > 0 && cores <= 4) {
    return true;
  }
  return false;
}

export function shouldDefaultEnhancedViewOff(): boolean {
  return isReducedMotionPreferred() || isLowTierMobileDevice();
}

export function resolveDefaultEnhancedView(): boolean {
  return !shouldDefaultEnhancedViewOff();
}
