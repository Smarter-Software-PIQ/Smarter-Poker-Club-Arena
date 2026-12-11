# 2026-12-10: the engine answers only our origins, and the HTML carries no inline boot script

OWASP ZAP (2026-12-08 scan, World Hub audit
`.agent/audits/2026-12-08-zap-scan-dependency-fixes.md`) reported two mediums
that reach this repository.

## 1. Engine CORS and WebSocket Origin (ships with the next certified engine cutover)

- `server/src/http/respond.ts` answered every request with
  `Access-Control-Allow-Origin: *`, and `server/Caddyfile` stamped the same
  wildcard over every response and answered every preflight itself. The engine
  now echoes the Origin only when it is ours (`server/src/http/allowedOrigins.ts`:
  smarter.poker, www.smarter.poker, capacitor://localhost, https://localhost,
  `ENGINE_CORS_EXTRA_ORIGINS`, and loopback only outside production), always
  sends `Vary: Origin`, and answers its own preflight. The Caddyfile now only
  proxies. Allowed request headers stay `Content-Type, Authorization`.
- The table, multi and channel WebSocket upgrades were judged on the bearer
  token alone (cross-site WebSocket hijacking). A browser upgrade from a
  foreign Origin is now refused 403 (`server/src/transport/upgradeOrigin.ts`).
  An upgrade with no Origin (server tooling, the World Hub's table socket
  probe) goes on to authentication as before. The private record gateway
  already checked Origin.
- `/health`'s coalesced public answer now carries the CORS of the request it
  answers, not of the request that filled the cache.
- `infra/monitoring/engine-01/Caddyfile` (operator managed) already pinned
  `https://smarter.poker` and stripped the upstream headers; it is unchanged.

Pinned by `server/src/transport/onlyOurOriginsReachTheEngine.law.test.ts`.

## 2. No inline boot script (client, publishes normally)

Club Arena runs on smarter.poker under the World Hub's Content-Security-Policy,
which is moving script-src off `'unsafe-inline'` (World Hub PR on the same
branch name). Three inline pieces would stop working under it:

- the self-healing boot check (an inline `<script>` in `index.html`) is now
  `public/boot-self-heal.js`, loaded as a classic script under the build base
  at the same place, and its two "Loading Failed" buttons get their handlers
  from `addEventListener` instead of `onclick="..."`;
- the async Google Fonts sheet switched itself to `media="all"` with an
  `onload="..."` attribute; the boot file now does that switch (the sheet may
  already have loaded, which `link.sheet` says);
- the prerendered landing swap must stay inline (it runs before first paint),
  so its constant text is `PRERENDER_LANDING_SCRIPT` and the World Hub's policy
  names it by sha256. The law pins the hash; change both together.

Pinned by `tests/the-boot-check-is-a-file-not-an-inline-script.law.test.ts`.
