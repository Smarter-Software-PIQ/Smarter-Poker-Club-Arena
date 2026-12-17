/**
 * The page a production spec opens raw engine sockets from (2026-12-17).
 *
 * Since #13139 (2026-12-11) the engine refuses every browser WebSocket upgrade
 * whose Origin is not one of ours (server/src/http/allowedOrigins.ts) with a
 * pre-handshake 403, which a browser reports only as `onerror` and close 1006.
 * `about:blank` has an opaque origin and sends `Origin: null`, so a spec that
 * opened its sockets there failed every open as "Channel open failed".
 *
 * This is a static JSON document on the app's own origin: the socket carries
 * `Origin: https://smarter.poker` like a player's, and no application code,
 * session or app socket runs on it. The page's CSP connect-src admits
 * wss://*.smarter.poker. Pinned by
 * tests/unit/engineSocketSpecsOpenFromAnAdmittedOrigin.test.ts.
 */
export const CHANNEL_TRANSPORT_PAGE = 'https://smarter.poker/hub/club-arena/build-info.json';
