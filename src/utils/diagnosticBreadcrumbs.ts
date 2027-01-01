/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DIAGNOSTIC BREADCRUMBS — Lazy-Loaded Sanitizer For Support Submissions
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Kept out of the first-paint entry chunk so initial load stays under the 320kB
 * gzipped ceiling. Scrubs poker hole cards, suit symbols, card arrays, emails,
 * JWTs, bearer headers, and query secrets from diagnostic breadcrumbs.
 */

const MAX_DIAGNOSTIC_BREADCRUMBS = 12;
const extraBreadcrumbs: string[] = [];

export function sanitizeDiagnosticBreadcrumbText(input: unknown): string {
  let raw = '';
  try {
    raw = typeof input === 'string' ? input : String(input ?? '');
  } catch {
    return '';
  }
  if (!raw) return '';
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(
      /((?:hole_?cards|my_?cards|pocket_?cards|hand_?cards|dealt_?cards)\s*[:=]\s*)(?:\[[^\]]*\]|"[^"]*"|'[^']*'|\S+)/gi,
      '$1[redacted]'
    )
    .replace(/(?:10|[2-9TJQKA])[♠♣♥♦]/g, '[card]')
    .replace(/\b(?:10|[2-9TJQKA])[cdhs](?:[\s,/|-]+(?:10|[2-9TJQKA])[cdhs])+\b/g, '[cards]')
    .replace(/\b(?:(?:10|[2-9TJQKA])[cdhs]){2,6}\b/g, '[cards]')
    .replace(/(?:[["'])(?:10|[2-9TJQKA])[cdhs](?:[\]"'])/g, '[card]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g, '[jwt]')
    .replace(/(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [token]')
    .replace(
      /((?:access_token|refresh_token|id_token|token|apikey|api_key|password|passwd|secret|authorization|key)=)[^&\s"'\\]+/gi,
      '$1[redacted]'
    )
    .replace(/(?=[A-Za-z_+/=]*[0-9])[A-Za-z0-9_+/=]{32,}/g, '[token]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export function recordDiagnosticBreadcrumb(
  kind: 'error' | 'warning' | 'route' | 'socket',
  source: string,
  detail = ''
): void {
  try {
    const cleanSource = sanitizeDiagnosticBreadcrumbText(source).slice(0, 48);
    const scrubbedDetail = sanitizeDiagnosticBreadcrumbText(detail).slice(0, 96);
    const stamp = new Date().toISOString().slice(11, 19);
    const formatted = [
      `${stamp} ${kind.toUpperCase()}`,
      cleanSource || null,
      scrubbedDetail || null,
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 160);
    if (!formatted) return;
    if (extraBreadcrumbs[extraBreadcrumbs.length - 1] === formatted) return;
    extraBreadcrumbs.push(formatted);
    if (extraBreadcrumbs.length > MAX_DIAGNOSTIC_BREADCRUMBS) {
      extraBreadcrumbs.splice(0, extraBreadcrumbs.length - MAX_DIAGNOSTIC_BREADCRUMBS);
    }
  } catch {
    /* never throw */
  }
}

export function getRecentErrorBreadcrumbs(limit = 3): string[] {
  const count = Math.max(1, Math.min(MAX_DIAGNOSTIC_BREADCRUMBS, Math.floor(limit) || 3));
  return extraBreadcrumbs.slice(-count);
}

export function clearDiagnosticBreadcrumbs(): void {
  extraBreadcrumbs.length = 0;
}
