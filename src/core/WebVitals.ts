/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  WEB VITALS — Core Web Vitals Performance Monitoring
 * ═══════════════════════════════════════════════════════════════════════════════
 * Reports Core Web Vitals (LCP, CLS, FCP, TTFB, INP) to the local console, in
 * development only.
 *
 * Low-risk, additive only — does NOT modify any existing behavior.
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import type { Metric } from 'web-vitals';

const isDev = import.meta.env.DEV;

/**
 * Log metric to console in dev mode with color-coded rating
 */
function logToConsole(metric: Metric) {
  const colors: Record<string, string> = {
    good: 'color: #0CCE6B; font-weight: bold',
    'needs-improvement': 'color: #FFA400; font-weight: bold',
    poor: 'color: #FF4E42; font-weight: bold',
  };

  const unit = metric.name === 'CLS' ? '' : 'ms';
  const value = metric.name === 'CLS' ? metric.value.toFixed(3) : Math.round(metric.value);

  console.debug(
    `%c[WebVitals] ${metric.name}: ${value}${unit} (${metric.rating})`,
    colors[metric.rating] || ''
  );
}

/**
 * Initialize Core Web Vitals monitoring.
 * Call once in main.tsx after app boot.
 *
 * Metrics collected:
 * - LCP (Largest Contentful Paint) — loading performance
 * - FCP (First Contentful Paint) — initial render speed
 * - CLS (Cumulative Layout Shift) — visual stability
 * - INP (Interaction to Next Paint) — responsiveness
 * - TTFB (Time to First Byte) — server response time
 */
export function initWebVitals() {
  // The console is the only reader, and only in development. Loading the library
  // statically put it in every player's first download for nothing (2026-12-22:
  // the initial load reached 321kB against its 320kB gate).
  if (!isDev) return;
  void import('web-vitals')
    .then(({ onCLS, onFCP, onINP, onLCP, onTTFB }) => {
      for (const observe of [onLCP, onFCP, onCLS, onINP, onTTFB]) observe(logToConsole);
    })
    .catch(() => {
      // Development-only measurement; the app does not depend on it.
    });
}
