import { useEffect } from 'react';
import { isLowTierMobileDevice, resolveDefaultEnhancedView } from './devicePerformanceTier';

/**
 * Returns true when low-priority idle modal chunk prefetching should be skipped
 * (e.g. Data Saver, sub-4G network, or constrained mobile hardware).
 */
export function shouldSkipIdleModalPrefetch(): boolean {
  if (typeof navigator === 'undefined') return true;
  const nav = navigator as Navigator & {
    connection?: { saveData?: boolean; effectiveType?: string };
  };
  if (nav.connection?.saveData === true) return true;
  if (typeof nav.connection?.effectiveType === 'string' && nav.connection.effectiveType !== '4g') {
    return true;
  }
  return isLowTierMobileDevice();
}

/**
 * Synchronizes `document.documentElement.dataset.reducedFx` (`html[data-reduced-fx]`)
 * with the player's effective `enhanced_view` setting.
 *
 * - When `enhancedView` is explicitly boolean, `data-reduced-fx` is `'false'`
 *   when `enhancedView === true` and `'true'` when `enhancedView === false`.
 * - When `enhancedView` is omitted/nullish, falls back to
 *   `resolveDefaultEnhancedView()` (which respects `prefers-reduced-motion: reduce`
 *   and constrained mobile hardware defaults).
 */

export function resolveReducedFxState(
  enhancedView?: boolean | null,
  prefersReducedMotion?: boolean
): boolean {
  if (typeof enhancedView === 'boolean') {
    return !enhancedView;
  }
  if (prefersReducedMotion === true) {
    return true;
  }
  return !resolveDefaultEnhancedView();
}

export function syncReducedFxAttribute(enhancedView?: boolean | null): boolean {
  const reduced = resolveReducedFxState(enhancedView);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.reducedFx = reduced ? 'true' : 'false';
  }
  return reduced;
}

export function useReducedFxSync(enhancedView?: boolean | null): void {
  useEffect(() => {
    syncReducedFxAttribute(enhancedView);

    if (
      typeof enhancedView === 'boolean' ||
      typeof window === 'undefined' ||
      typeof window.matchMedia !== 'function'
    ) {
      return undefined;
    }

    let mql: MediaQueryList | null = null;
    try {
      mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    } catch {
      mql = null;
    }
    if (!mql) return undefined;

    const onChange = () => {
      syncReducedFxAttribute(null);
    };

    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql?.removeEventListener('change', onChange);
    }
    return undefined;
  }, [enhancedView]);
}
