/**
 * Preload and asynchronously decode the approved Cobalt composite WebP once per
 * session when a tournament table mounts, preventing first-paint texture decode
 * pop-in on mobile WebKit when the dock or break console opens.
 */
const COBALT_ART_URL = `${import.meta.env.BASE_URL}assets/club-buttons/cobalt-dashboard/approved-reference.webp`;

let cobaltArtPreloaded = false;

export function preloadTournamentCobaltArt(): void {
  if (cobaltArtPreloaded || typeof document === 'undefined' || !document.head) return;
  cobaltArtPreloaded = true;
  if (!document.head.querySelector('link[data-ca-cobalt-preload="true"]')) {
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'image';
    link.type = 'image/webp';
    link.href = COBALT_ART_URL;
    link.dataset.caCobaltPreload = 'true';
    document.head.appendChild(link);
  }
  if (typeof Image !== 'undefined') {
    const img = new Image();
    img.decoding = 'async';
    img.src = COBALT_ART_URL;
  }
}

/** Test seam: reset the once-per-session Cobalt preload guard. */
export function __resetTournamentCobaltPreloadForTests(): void {
  cobaltArtPreloaded = false;
  if (typeof document !== 'undefined' && document.head) {
    document.head.querySelector('link[data-ca-cobalt-preload="true"]')?.remove();
  }
}
