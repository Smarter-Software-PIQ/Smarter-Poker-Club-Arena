/*
 * SELF-HEALING BOOT CHECK (moved out of index.html on 2026-12-10).
 *
 * Detects a Next.js soft-navigation black screen and recovers. When the World
 * Hub navigates here via client-side routing, type="module" scripts don't
 * re-execute, leaving #root empty. This script detects that condition and
 * forces a full page reload to properly boot the SPA.
 *
 * Dan 2026-04-17: Mobile cold boot with 100+ lazy chunks can take 5-8s. The
 * old 2500ms check was triggering false-positive reloads every 20s on phones.
 * Raised CHECK_DELAY to 10000ms. Also added a boot sentinel
 * (window.__CLUB_ARENA_BOOTING__) that main.tsx sets on import - if the
 * sentinel is set, the self-heal stands down because React has started (even
 * if mount hasn't finished yet).
 *
 * WHY IT IS A FILE (2026-12-10): it used to be an inline <script> in
 * index.html. Club Arena is served on smarter.poker under the World Hub's
 * Content-Security-Policy, which is moving off 'unsafe-inline'; a file from
 * our own origin is allowed by 'self'. It is a classic (not module) script
 * loaded synchronously right after main.tsx's tag, exactly where the inline
 * copy ran. Pinned by tests/the-boot-check-is-a-file-not-an-inline-script.law.test.ts.
 */

// THE ASYNC FONT SHEET (index.html, link#ca-font-sheet). It is fetched as a
// print sheet so it never blocks first paint, and switched to every medium
// once it has loaded. That switch used to be an inline onload="..." attribute,
// which a policy without inline handlers never runs: the fonts would then stay
// print-only for good. By the time this runs (end of <body>) the sheet may
// already have loaded, which `sheet` tells us.
(function () {
  try {
    var fontSheet = document.getElementById('ca-font-sheet');
    if (!fontSheet) return;
    var applyFonts = function () {
      fontSheet.media = 'all';
    };
    if (fontSheet.sheet) applyFonts();
    else fontSheet.addEventListener('load', applyFonts, { once: true });
  } catch (e) {}
})();

(function () {
  var CHECK_DELAY = 10000;
  var MAX_RETRIES = 2;
  // NATIVE (2026-09-07): inside the Capacitor shell there is no World Hub
  // soft-navigation to heal, no cache to nuke and no service worker to
  // unregister. A reload loop here would only mask a real boot failure
  // behind two silent restarts. Zero retries: go straight to the visible
  // error, and let the player relaunch. The bridge is injected before
  // any page script runs, so this check is reliable at this point.
  var NATIVE = false;
  try {
    NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  } catch (e) {}
  if (NATIVE) MAX_RETRIES = 0;
  // The one class every native-only stylesheet rule hangs off
  // (src/styles/club-engine.css, "THE APP"). Set here, before any CSS
  // applies, so there is no frame where the document rubber-bands.
  if (NATIVE) document.documentElement.classList.add('ca-native');
  var RETRY_KEY = '__club_arena_recovery';
  var retryCount = 0;
  try {
    retryCount = parseInt(sessionStorage.getItem(RETRY_KEY) || '0', 10);
  } catch (e) {}

  setTimeout(function () {
    var root = document.getElementById('root');
    // Only reload if: (a) #root is empty, AND (b) main.tsx never even imported.
    // The sentinel flips to true the moment main.tsx runs. If it's true, React
    // is booting - just slow. Don't reload, or we'll thrash the chunk loader.
    var mainNeverStarted = !window.__CLUB_ARENA_BOOTING__;
    if (
      root &&
      root.childNodes.length === 0 &&
      mainNeverStarted &&
      retryCount < MAX_RETRIES
    ) {
      try {
        sessionStorage.setItem(RETRY_KEY, String(retryCount + 1));
      } catch (e) {}

      // On first retry, nuke stale service worker caches that may be causing blank pages
      if (retryCount === 0 && 'caches' in window) {
        caches
          .keys()
          .then(function (keys) {
            keys.forEach(function (key) {
              caches.delete(key);
            });
          })
          .catch(function () {});
      }

      // On second retry, also unregister the service worker entirely
      if (retryCount >= 1 && 'serviceWorker' in navigator) {
        navigator.serviceWorker
          .getRegistrations()
          .then(function (regs) {
            regs.forEach(function (reg) {
              reg.unregister();
            });
          })
          .catch(function () {});
      }

      // Small delay to let cache/SW cleanup finish before reload
      setTimeout(
        function () {
          window.location.reload();
        },
        retryCount > 0 ? 500 : 100
      );
    } else if (
      retryCount >= MAX_RETRIES &&
      root &&
      root.childNodes.length === 0 &&
      mainNeverStarted
    ) {
      try {
        sessionStorage.removeItem(RETRY_KEY);
      } catch (e) {}
      // Last resort: show a visible error so the page isn't just blank
      root.innerHTML = NATIVE
        ? '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a1a;color:#fff;font-family:Inter,system-ui,sans-serif;text-align:center;padding:2rem"><div><h1 style="font-size:1.5rem;margin-bottom:1rem">Loading Failed</h1><p style="color:rgba(255,255,255,0.6);margin-bottom:1.5rem">Please Close And Reopen The App.</p><button id="ca-boot-retry" style="padding:10px 24px;border:none;border-radius:8px;background:#3b82f6;color:#fff;font-size:1rem;cursor:pointer">Try Again</button></div></div>'
        : '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a1a;color:#fff;font-family:Inter,system-ui,sans-serif;text-align:center;padding:2rem"><div><h1 style="font-size:1.5rem;margin-bottom:1rem">Loading Failed</h1><p style="color:rgba(255,255,255,0.6);margin-bottom:1.5rem">Please Clear Your Browser Cache And Reload.</p><button id="ca-boot-retry" style="padding:10px 24px;border:none;border-radius:8px;background:#3b82f6;color:#fff;font-size:1rem;cursor:pointer">Clear Cache & Reload</button></div></div>';
      // The button's action is attached here, not written into the markup as
      // onclick="...": the page's Content-Security-Policy allows no inline
      // event handlers, so an onclick attribute would never run.
      var retry = document.getElementById('ca-boot-retry');
      if (retry) {
        retry.addEventListener('click', function () {
          if (!NATIVE && 'caches' in window) {
            try {
              caches.keys().then(function (k) {
                k.forEach(function (n) {
                  caches.delete(n);
                });
              });
            } catch (e) {}
          }
          location.reload();
        });
      }
    }
  }, CHECK_DELAY);

  // Clear retry counter on successful mount
  var observer = new MutationObserver(function (mutations, obs) {
    var root = document.getElementById('root');
    if (root && root.childNodes.length > 0) {
      try {
        sessionStorage.removeItem(RETRY_KEY);
      } catch (e) {}
      obs.disconnect();
    }
  });
  var rootEl = document.getElementById('root');
  if (rootEl) {
    observer.observe(rootEl, { childList: true });
  }
})();
