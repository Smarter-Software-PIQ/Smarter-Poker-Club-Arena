/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  HubFrame — a World Hub page living inside a table slot
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-09-04: the "+" tab "is basically opening up a new browser tab
 * internally, it shouldn't be limited to just poker ... go to social, media,
 * or trivia or training or any other world hub page, I should still see my
 * action bar, I should still be able to swipe right or left."
 *
 * THE ONE SANCTIONED IFRAME. CLAUDE.md 1.3 forbids iframe code, and the rule
 * is right about what it was written against: embedding Club Arena INSIDE the
 * World Hub (the ClubArenaEmbed era) and the postMessage bridges that came
 * with it. Social, Media, Trivia and Training are Next.js pages in the World
 * Hub, a different application from this SPA, and the only way to show one
 * inside a slot while the strip and every running table stay mounted is a
 * same-origin frame. Dan approved exactly that on 2026-09-04. It uses NO
 * postMessage and NO reach back into the parent window: smarter.poker sends
 * `X-Frame-Options: SAMEORIGIN`, and same-origin means this component can read
 * the frame's location and listen on its document directly.
 *
 * WHAT THE FRAME DOES BESIDES SHOWING THE PAGE:
 *
 *  1. SWIPE. A touch that starts on the hub page lands in the frame's
 *     document, which the container's `onTouchStart` on the swipe track never
 *     sees. So the frame's document gets the same three handlers, through a
 *     ref the container keeps current, and a swipe over Social moves the strip
 *     exactly as a swipe over the felt does. Re-attached on every `load`,
 *     because a full navigation inside the frame is a new document.
 *
 *  2. KEYS. The strip's Alt+Shift+Arrow reorder is
 *     forwarded from the frame document through the same kind of ref. Tab and
 *     the digits are NOT: inside a web page Tab moves focus and a digit may
 *     answer a Trivia question, and a real browser tab does not steal those
 *     from the page.
 *
 *  3. LOCATION. Next.js moves between pages with pushState, which no parent
 *     can hear, so the frame's location is polled (HUB_FRAME_POLL_MS). A change
 *     renames the pill and is remembered as `hubUrl`, so tile view and back
 *     reopens the page the player was on.
 *
 *  4. CLUB ARENA. A link inside the hub back to /hub/club-arena/... must NOT
 *     boot a second copy of this app inside the first (Dan's ruling). Anchor
 *     clicks are caught in the capture phase before the frame follows them;
 *     programmatic navigations the poll catches on the next tick, before the
 *     second app has finished loading. Either way the container converts the
 *     tab in place.
 *
 *  5. OFF-SITE. A link to another origin opens in a REAL browser tab. Stripe
 *     Checkout and OAuth providers send X-Frame-Options: DENY, so a frame that
 *     followed one would go blank at the exact moment the player is paying or
 *     signing in. (A programmatic redirect off-site is the hub page's own to
 *     break out of; this catches every anchor.)
 *
 *  6. QUIET IN THE BACKGROUND. When the tab goes inactive, every playing
 *     <video>/<audio> in the frame is paused - a Media page must not keep
 *     talking over a hand. It is not resumed on return; the player presses
 *     play, like any paused player.
 *
 *  7. Pages remain mounted until the player closes their tab. Background
 *     inactivity never unloads the page or discards its in-page state.
 *
 * `src` is read once at mount so location updates do not reload the page.
 */

import { useEffect, useRef, useState, type RefObject } from 'react';
import './HubFrame.css';
import {
  HUB_FRAME_POLL_MS,
  HUB_FRAME_STALL_MS,
  clubArenaPathFromHubUrl,
  isOffSite,
} from '../../utils/hubTab';
import { openInBrowser } from '../../lib/openExternal';
import { setPresenceScene } from '../../lib/presenceLocation';

/** The container's swipe handlers, on the shape a native TouchEvent satisfies. */
export interface HubFrameSwipeHandlers {
  start: (e: TouchEvent) => void;
  move: (e: TouchEvent) => void;
  end: (e: TouchEvent) => void;
  cancel: () => void;
}

export interface HubFrameProps {
  tabId: string;
  /** Initial World Hub path (`/hub/social`). Read at mount only. */
  src: string;
  /** Accessible name for the frame - the tab's title. */
  title: string;
  /** Is this tab the one on screen (and the container visible)? */
  active: boolean;
  swipe: RefObject<HubFrameSwipeHandlers>;
  /** The strip's keyboard handler; only the Alt-modified shortcut (Alt+Shift+Arrow reorder) is forwarded. Optional. */
  keys?: RefObject<((e: KeyboardEvent) => void) | null>;
  /** The frame is on a different World Hub page now (path + search). */
  onLocationChange: (tabId: string, path: string) => void;
  /** The frame is heading into Club Arena; `caPath` is relative to the SPA basename. */
  onClubArenaTarget: (tabId: string, caPath: string) => void;
}

/**
 * MultiTablePage hoists the single GlobalHeader to viewport y = 0 above the
 * ticker and action bar for every page tab (Lobby and Hub). Suppress the
 * duplicate UniversalHeader inside the same-origin World Hub frame so a second
 * global header never appears below the action bar, and zero --sp-header-height
 * so the framed page's sticky sub-bars sit flush against the frame's top edge.
 */
const HUB_FRAME_HEADER_STYLE_ID = 'ca-hub-frame-suppress-header';
const HUB_FRAME_HEADER_STYLE_CSS = [
  'header[data-artwork="approved-global-header"],',
  'header.approved-global-header,',
  '.approved-global-header__clearance,',
  '.universal-header {',
  '  display: none !important;',
  '}',
  ':root {',
  '  --sp-header-height: 0px !important;',
  '}',
].join('\n');

function suppressFramedGlobalHeader(doc: Document): void {
  try {
    if (!doc.getElementById(HUB_FRAME_HEADER_STYLE_ID)) {
      const style = doc.createElement('style');
      style.id = HUB_FRAME_HEADER_STYLE_ID;
      style.textContent = HUB_FRAME_HEADER_STYLE_CSS;
      (doc.head ?? doc.documentElement)?.appendChild(style);
    }
    doc.documentElement?.style.setProperty('--sp-header-height', '0px');
  } catch {
    /* cross-origin or detached document; nothing to style */
  }
}

/** Pause everything playing in a document. Exported for the unit test. */
export function pauseMediaIn(doc: Document): number {
  let paused = 0;
  doc.querySelectorAll<HTMLMediaElement>('video, audio').forEach((el) => {
    if (!el.paused) {
      try {
        el.pause();
        paused++;
      } catch {
        /* a detached or errored element; nothing to quiet */
      }
    }
  });
  return paused;
}

export function HubFrame({
  tabId,
  src,
  title,
  active,
  swipe,
  keys,
  onLocationChange,
  onClubArenaTarget,
}: HubFrameProps) {
  const ref = useRef<HTMLIFrameElement>(null);
  const initialSrc = useRef(src).current;
  const lastPropSrcRef = useRef(src);
  /* Latest callbacks, so the one-time effect below never calls a stale one. */
  const cbRef = useRef({ onLocationChange, onClubArenaTarget });
  cbRef.current = { onLocationChange, onClubArenaTarget };
  /* The last same-origin page the frame was on: what an explicit Reload restores. */
  const lastPathRef = useRef(src);

  // When an external caller (e.g. OPEN_HUB_TAB for a different ?hand=<id>) updates
  // `src` on an already-open hub tab, navigate the existing same-origin iframe
  // in place without remounting it.
  useEffect(() => {
    if (src === lastPropSrcRef.current) return;
    lastPropSrcRef.current = src;
    lastPathRef.current = src;
    const iframe = ref.current;
    if (!iframe) return;
    try {
      const current = iframe.contentWindow?.location;
      if (current && `${current.pathname}${current.search}` !== src) {
        current.assign(src);
      }
    } catch {
      iframe.src = src;
    }
  }, [src]);
  /* A frame does not LOAD until its tab has been on screen once. Tabs restored
     after a reload arrive inactive, and three Next.js apps booting behind a
     live hand on a phone wastes resources before a page is requested.
     Latches true on first activation and never resets. */
  const [armed, setArmed] = useState(active);
  if (active && !armed) setArmed(true);

  /* While this page fills the active tab it reports where the person is by
     itself (it is a window of its own), so the arena around it says nothing
     (src/lib/presenceLocation.ts). No bridge: this only sets arena state. */
  useEffect(() => {
    if (!active) return;
    const owner = `hub:${tabId}`;
    setPresenceScene(owner, { kind: 'hub' });
    return () => setPresenceScene(owner, null);
  }, [active, tabId]);
  /* 8. A PAGE THAT IS STILL COMING says so. A whole Next.js app takes seconds
     to boot, and a black slot with nothing on it reads as "broken". The
     overlay names the page it is fetching and, if the frame has not fired
     `load` inside HUB_FRAME_STALL_MS, offers Reload - the only recovery a
     browser tab has either. Cleared by the frame's own load event; shown
     again when an idle-unloaded frame is brought back. */
  const [loading, setLoading] = useState(true);
  const [stalled, setStalled] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const iframe = ref.current;
    if (!iframe) return;
    let lastHref = '';
    let detachDoc: (() => void) | null = null;
    let converted = false;

    const readLocation = (): URL | null => {
      try {
        const href = iframe.contentWindow?.location.href;
        if (!href || href === 'about:blank') return null;
        return new URL(href);
      } catch {
        /* Cross-origin: the player followed a link off smarter.poker. Nothing
           to read, nothing to do - the tab keeps its last known name. */
        return null;
      }
    };

    const headedIntoClubArena = (caPath: string) => {
      if (converted) return;
      converted = true;
      cbRef.current.onClubArenaTarget(tabId, caPath);
    };

    const attach = () => {
      detachDoc?.();
      detachDoc = null;
      let doc: Document | null = null;
      try {
        doc = iframe.contentDocument;
      } catch {
        doc = null;
      }
      if (!doc) return;

      suppressFramedGlobalHeader(doc);

      const onStart = (e: TouchEvent) => swipe.current?.start(e);
      const onMove = (e: TouchEvent) => swipe.current?.move(e);
      const onEnd = (e: TouchEvent) => swipe.current?.end(e);
      const onCancel = () => swipe.current?.cancel();
      /* Only the strip's MODIFIED shortcut (Alt+Shift+Arrow reorder)
         crosses the frame boundary. Tab and the digits are ordinary keys inside a
         web page - Tab moves focus, digits answer a Trivia question - and a real
         browser tab does not steal them from the page (Dan 2026-09-05 audit). */
      const onKey = (e: KeyboardEvent) => {
        if (!e.altKey) return;
        keys?.current?.(e);
      };
      const onClick = (e: MouseEvent) => {
        const target = e.target as Element | null;
        const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
        if (!anchor) return;
        let url: URL;
        try {
          url = new URL(anchor.getAttribute('href') ?? '', doc!.baseURI);
        } catch {
          return;
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
        if (isOffSite(url, window.location.origin)) {
          // Off-site: a real browser tab, never the frame (see 5 above).
          e.preventDefault();
          e.stopPropagation();
          openInBrowser(url.href);
          return;
        }
        const caPath = clubArenaPathFromHubUrl(url.pathname + url.search);
        if (caPath === null) return;
        e.preventDefault();
        e.stopPropagation();
        headedIntoClubArena(caPath);
      };

      doc.addEventListener('touchstart', onStart, { passive: true });
      doc.addEventListener('touchmove', onMove, { passive: true });
      doc.addEventListener('touchend', onEnd, { passive: true });
      doc.addEventListener('touchcancel', onCancel, { passive: true });
      doc.addEventListener('keydown', onKey);
      doc.addEventListener('click', onClick, true);
      detachDoc = () => {
        doc!.removeEventListener('touchstart', onStart);
        doc!.removeEventListener('touchmove', onMove);
        doc!.removeEventListener('touchend', onEnd);
        doc!.removeEventListener('touchcancel', onCancel);
        doc!.removeEventListener('keydown', onKey);
        doc!.removeEventListener('click', onClick, true);
      };
    };

    const check = () => {
      const url = readLocation();
      if (!url || url.href === lastHref) return;
      lastHref = url.href;
      const pathAndSearch = url.pathname + url.search;
      const caPath = clubArenaPathFromHubUrl(pathAndSearch);
      if (caPath !== null) {
        headedIntoClubArena(caPath);
        return;
      }
      lastPathRef.current = pathAndSearch;
      try {
        if (iframe.contentDocument) suppressFramedGlobalHeader(iframe.contentDocument);
      } catch {
        /* cross-origin frame */
      }
      cbRef.current.onLocationChange(tabId, pathAndSearch);
    };

    const onLoad = () => {
      attach();
      check();
      // about:blank (the idle unload) is not a page arriving.
      let blank = false;
      try {
        blank = (iframe.contentWindow?.location.href ?? 'about:blank') === 'about:blank';
      } catch {
        blank = false; // cross-origin IS a page, just not one we can read
      }
      if (!blank) {
        setLoading(false);
        setStalled(false);
      }
    };

    iframe.addEventListener('load', onLoad);
    /* The document may already be there (bfcache, a synchronous about:blank
       that is then replaced): attach now as well as on load. */
    attach();
    const timer = window.setInterval(check, HUB_FRAME_POLL_MS);

    return () => {
      window.clearInterval(timer);
      iframe.removeEventListener('load', onLoad);
      detachDoc?.();
    };
    // Mount-once by design: see the header comment on `src`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Background media pauses without unloading the page. */
  useEffect(() => {
    const iframe = ref.current;
    if (!iframe) return;

    if (active) return;
    // Never loaded: nothing to quiet and nothing to unload.
    if (!armed) return;

    try {
      const doc = iframe.contentDocument;
      if (doc) pauseMediaIn(doc);
    } catch {
      /* cross-origin frame: nothing we can quiet */
    }
  }, [active, armed]);

  /* The stall clock: armed, still loading, on screen. */
  useEffect(() => {
    if (!armed || !loading || !active) return;
    setStalled(false);
    const timer = window.setTimeout(() => setStalled(true), HUB_FRAME_STALL_MS);
    return () => window.clearTimeout(timer);
  }, [armed, loading, active, reloadNonce]);

  const reload = () => {
    const iframe = ref.current;
    if (!iframe) return;
    setLoading(true);
    setStalled(false);
    setReloadNonce((n) => n + 1);
    iframe.src = lastPathRef.current;
  };

  return (
    <div className="hub-frame" data-hub-loading={armed && loading ? 'true' : 'false'}>
      <iframe
        ref={ref}
        className="multi-table-page__hub-frame"
        src={armed ? initialSrc : undefined}
        title={title}
        data-hub-active={active ? 'true' : 'false'}
        data-ca-hub-frame="true"
        /* Same-origin, no sandbox: the World Hub is our own app and needs its
           storage, its scripts and its forms exactly as it has them standalone.
           Sandboxing would also make it a foreign origin and take away the
           location read and the document listeners this component exists for. */
        allow="autoplay; fullscreen; clipboard-write; microphone; camera"
        referrerPolicy="same-origin"
      />
      {armed && loading && (
        <div className="hub-frame__overlay" role="status" aria-live="polite">
          <div className="hub-frame__spinner" aria-hidden="true" />
          <span className="hub-frame__label">Loading {title}</span>
          {stalled && (
            <button type="button" className="hub-frame__reload" onClick={reload}>
              Reload
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default HubFrame;

/** External tasks run with an opaque origin, without popups, downloads or top navigation. */
export function TaskFrame({ src, title }: { src: string; title: string }) {
  const own = src === '/hub/player-survey';
  return (
    <section className="micro-frame">
      <p>If This Task Cannot Load Inside Smarter.Poker, Close It And Choose Another Task.</p>
      <iframe
        title={title}
        src={src}
        sandbox={own ? 'allow-forms allow-scripts allow-same-origin' : 'allow-forms allow-scripts'}
        referrerPolicy="no-referrer"
      />
    </section>
  );
}
