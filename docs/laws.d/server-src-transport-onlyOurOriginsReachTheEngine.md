# server/src/transport/onlyOurOriginsReachTheEngine.law.test.ts

OWASP ZAP medium, 2026-12-10: every engine HTTP answer carried
`Access-Control-Allow-Origin: *` (server/src/http/respond.ts and
server/Caddyfile) and a WebSocket upgrade was judged on its token alone. The
law pins that the engine echoes the origin only for smarter.poker, www and the
two native app webviews (never `*`, always `Vary: Origin`), keeps the preflight
headers at `Content-Type, Authorization`, refuses a foreign browser Origin with
403 on the table, multi and channel sockets while our origin and a missing
Origin still upgrade, and that no engine source or Caddyfile writes a wildcard.
