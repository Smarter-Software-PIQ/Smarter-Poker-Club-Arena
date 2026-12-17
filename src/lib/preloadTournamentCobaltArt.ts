/**
 * Preload and asynchronously decode the approved Cobalt composite WebP once per
 * session when a tournament table mounts, preventing first-paint texture decode
 * pop-in on mobile WebKit when the dock or break console opens.
 *
 * Uses `fetchPriority="low"` by default during normal table play so the artwork
 * never competes with critical JS/CSS/felt resources on slow cellular networks,
 * and exposes `boostTournamentCobaltArtPriority()` to upgrade priority and
 * decode eagerly when a break or add-on window is imminent or active.
 */
const COBALT_ART_URL = `${import.meta.env.BASE_URL}assets/club-buttons/cobalt-dashboard/approved-reference.webp`;

export type CobaltPreloadPriority = 'low' | 'high' | 'auto';

let cobaltArtPreloaded = false;
let cobaltArtBoosted = false;
let cobaltPreloadImg: HTMLImageElement | null = null;

function applyFetchPriority(
  el: HTMLLinkElement | HTMLImageElement,
  priority: CobaltPreloadPriority
): void {
  try {
    el.setAttribute('fetchpriority', priority);
  } catch {
    /* ignore */
  }
  try {
    (el as (HTMLLinkElement | HTMLImageElement) & { fetchPriority?: string }).fetchPriority =
      priority;
  } catch {
    /* ignore */
  }
}

export function preloadTournamentCobaltArt(options?: {
  fetchPriority?: CobaltPreloadPriority;
}): void {
  if (typeof document === 'undefined' || !document.head) return;
  const priority: CobaltPreloadPriority = options?.fetchPriority ?? 'low';
  if (cobaltArtPreloaded) {
    if (priority === 'high') boostTournamentCobaltArtPriority();
    return;
  }
  cobaltArtPreloaded = true;
  if (priority === 'high') cobaltArtBoosted = true;
  let link = document.head.querySelector<HTMLLinkElement>('link[data-ca-cobalt-preload="true"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'image';
    link.type = 'image/webp';
    link.href = COBALT_ART_URL;
    link.dataset.caCobaltPreload = 'true';
    applyFetchPriority(link, priority);
    document.head.appendChild(link);
  } else {
    applyFetchPriority(link, priority);
  }
  if (typeof Image !== 'undefined') {
    const img = new Image();
    img.decoding = 'async';
    applyFetchPriority(img, priority);
    img.src = COBALT_ART_URL;
    cobaltPreloadImg = img;
    if (priority === 'high') {
      void img.decode?.().catch(() => undefined);
    }
  }
}

/**
 * Upgrade the existing Cobalt artwork preload to high priority and initiate
 * off-main-thread decode when a break or add-on window is imminent or active.
 * Never creates a duplicate preload link.
 */
export function boostTournamentCobaltArtPriority(): void {
  if (cobaltArtBoosted || typeof document === 'undefined' || !document.head) return;
  if (!cobaltArtPreloaded) {
    preloadTournamentCobaltArt({ fetchPriority: 'high' });
    return;
  }
  cobaltArtBoosted = true;
  const link = document.head.querySelector<HTMLLinkElement>('link[data-ca-cobalt-preload="true"]');
  if (link) {
    applyFetchPriority(link, 'high');
  }
  if (cobaltPreloadImg) {
    applyFetchPriority(cobaltPreloadImg, 'high');
    void cobaltPreloadImg.decode?.().catch(() => undefined);
  } else if (typeof Image !== 'undefined') {
    const img = new Image();
    img.decoding = 'async';
    applyFetchPriority(img, 'high');
    img.src = COBALT_ART_URL;
    cobaltPreloadImg = img;
    void img.decode?.().catch(() => undefined);
  }
}

/** Test seam: reset the once-per-session Cobalt preload and boost guards. */
export function __resetTournamentCobaltPreloadForTests(): void {
  cobaltArtPreloaded = false;
  cobaltArtBoosted = false;
  cobaltPreloadImg = null;
  if (typeof document !== 'undefined' && document.head) {
    document.head.querySelector('link[data-ca-cobalt-preload="true"]')?.remove();
  }
}
