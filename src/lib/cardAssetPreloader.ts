/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  CARD ASSET PRELOADER — zero-flash table mount deck face pre-decoder
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Preloads and calls `img.decode()` on the active deck's 52 card face assets
 * when `TablePage` mounts so hand #1 renders with 0ms visual flash.
 *
 * Properties:
 *   - Deduped per deck theme key (`4color` / `2color` / `colorblind`).
 *   - Idle-friendly: uses `requestIdleCallback` (with `setTimeout` fallback)
 *     and bounded concurrency so WebSocket / main-thread frames stay smooth.
 *   - Safe in jsdom / SSR: gracefully no-ops when `window` or `Image` is absent
 *     and never rejects with unhandled errors.
 *   - Retains decoded `HTMLImageElement` references so the browser keeps the
 *     decoded bitmaps warm across hand #1.
 */

import { MEDIA_BASE } from '../utils/mediaBase';
import type { DeckStyle } from '../components/table/CardImage';

const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'] as const;
const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'j', 'q', 'k', 'a'] as const;

export interface DeckPreloadResult {
  readonly deckKey: DeckStyle;
  readonly total: number;
  readonly decoded: number;
  readonly failed: number;
  readonly skipped: boolean;
}

export interface DeckPreloadOptions {
  /** Schedule preload during browser idle time when available (default: true). */
  idle?: boolean;
  /** Maximum concurrent image decodes (default: 6). */
  concurrency?: number;
}

const completedDecks = new Map<DeckStyle, DeckPreloadResult>();
const inFlightDecks = new Map<DeckStyle, Promise<DeckPreloadResult>>();
const retainedDecodedImages = new Map<string, HTMLImageElement>();

/**
 * Resolve all 52 card face image URLs for the given deck style, matching
 * `CardImage.getCardImagePath`. The `'colorblind'` deck renders pure DOM/CSS
 * faces so it requires 0 image requests.
 */
export function getDeckCardFaceUrls(deckStyle: DeckStyle): string[] {
  if (deckStyle === 'colorblind') return [];
  const assetDeck = deckStyle === '2color' ? '2color' : '4color';
  const base = MEDIA_BASE;
  const urls: string[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      urls.push(`${base}cards/${assetDeck}/${suit}_${rank}.webp`);
    }
  }
  return urls;
}

export function isDeckAssetsPreloaded(deckStyle: DeckStyle): boolean {
  if (deckStyle === 'colorblind') return true;
  return completedDecks.has(deckStyle);
}

function scheduleIdleStep(cb: () => void): void {
  if (typeof window === 'undefined') {
    cb();
    return;
  }
  const win = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
  };
  if (typeof win.requestIdleCallback === 'function') {
    win.requestIdleCallback(() => cb(), { timeout: 250 });
  } else {
    window.setTimeout(cb, 0);
  }
}

function decodeSingleCardUrl(url: string): Promise<HTMLImageElement | null> {
  if (retainedDecodedImages.has(url)) {
    return Promise.resolve(retainedDecodedImages.get(url) ?? null);
  }
  if (typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  const attempt = (targetUrl: string): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (typeof img.decode === 'function') {
          void img
            .decode()
            .then(() => resolve(img))
            .catch(() => resolve(img));
        } else {
          resolve(img);
        }
      };
      img.onerror = () => reject(new Error(`card_preload_failed:${targetUrl}`));
      img.src = targetUrl;
    });

  return attempt(url)
    .catch(() =>
      url.endsWith('.webp') ? attempt(url.replace(/\.webp$/, '.png')) : Promise.reject()
    )
    .then((img) => {
      retainedDecodedImages.set(url, img);
      return img;
    })
    .catch(() => null);
}

/**
 * Preload & `img.decode()` all card faces for `deckStyle`, deduped per deck
 * theme. Safe in SSR and jsdom environments.
 */
export function preloadDeckCardAssets(
  deckStyle: DeckStyle,
  options: DeckPreloadOptions = {}
): Promise<DeckPreloadResult> {
  const cached = completedDecks.get(deckStyle);
  if (cached) return Promise.resolve(cached);

  const existing = inFlightDecks.get(deckStyle);
  if (existing) return existing;

  const urls = getDeckCardFaceUrls(deckStyle);
  if (urls.length === 0 || typeof window === 'undefined' || typeof Image === 'undefined') {
    const skippedResult: DeckPreloadResult = {
      deckKey: deckStyle,
      total: urls.length,
      decoded: 0,
      failed: 0,
      skipped: true,
    };
    if (urls.length === 0) completedDecks.set(deckStyle, skippedResult);
    return Promise.resolve(skippedResult);
  }

  const concurrency = Math.max(1, Math.min(12, Math.floor(options.concurrency ?? 6)));
  const useIdle = options.idle !== false;

  const task = new Promise<DeckPreloadResult>((resolve) => {
    const start = () => {
      let nextIdx = 0;
      let decoded = 0;
      let failed = 0;

      const worker = async () => {
        while (nextIdx < urls.length) {
          const url = urls[nextIdx++];
          const img = await decodeSingleCardUrl(url);
          if (img) decoded += 1;
          else failed += 1;
        }
      };

      void Promise.all(Array.from({ length: concurrency }, worker)).then(() => {
        const result: DeckPreloadResult = {
          deckKey: deckStyle,
          total: urls.length,
          decoded,
          failed,
          skipped: false,
        };
        if (failed === 0) {
          completedDecks.set(deckStyle, result);
        }
        inFlightDecks.delete(deckStyle);
        resolve(result);
      });
    };

    if (useIdle) {
      scheduleIdleStep(start);
    } else {
      start();
    }
  });

  inFlightDecks.set(deckStyle, task);
  return task;
}

/** Tests only: clear preloader caches and retained images. */
export function _resetCardAssetPreloaderForTests(): void {
  completedDecks.clear();
  inFlightDecks.clear();
  retainedDecodedImages.clear();
}
