# Signed-In Sessions: Every Money And Role Door Asks, And A Refreshed Token Renews A Live Socket

2026-12-10, security swarm lane W2-A.

## The access-token lifetime is still seven days

Measured read-only on production without reading any token (counts and
intervals over `auth.sessions` / `auth.refresh_tokens`): of 7,301 sessions
created in the last 30 days, the median first refresh came 615,015 s after
the session was created (p25 254,376 s, p75 756,365 s). In the last three days
2,514 sessions were created and 12 refreshed. A one-hour token would refresh
about every 3,500 s. So `jwt_exp` is still about 604,800 s, and PostgREST keeps
honouring a signed-out session's token for up to a week everywhere a door does
not ask `fn_caller_session_is_live()`.

The lifetime is a project auth setting, not a migration. To shorten it after
this change is live (client and engine both): Supabase dashboard, project
kuklfnapbkmacvwxktbh, Authentication, then Sessions (or "JWT Keys" / "JWT
expiry limit" on older layouts): set the access token expiry to 3600 seconds
and save. Existing tokens keep their old `exp`; every client refreshes on its
own schedule from then on.

## 1. 82 more money and role doors refuse a signed-out session

Migration `20261211015845_every_money_and_role_door_asks_for_a_live_session`
puts one statement at the top of each listed door:
`IF NOT public.fn_caller_session_is_live() THEN RAISE EXCEPTION 'SESSION_REVOKED: ...' USING ERRCODE = '28000'`.
It reads each live definition, inserts the guard after the top-level BEGIN,
re-executes it, asserts owner/ACL/SECURITY DEFINER/settings unchanged, and then
proves every door refuses a signed-out claim set (role authenticated, a
session_id that names no session) with 28000 before it commits. Engine,
pg_cron, migrations and service_role pass. Native proof:
`tests/sql/sessions-2026-12-10/run.sh`. Law:
`tests/every-money-and-role-door-asks-for-a-live-session.law.test.ts`.

Not touched: `fn_promo_disburse` (lane money-races), and the ten functions
`20261211013933` takes away from the browser roles.

## 2. Any refused door hands a dead session to sign-in

`src/lib/supabase.ts` sends every 401/403 REST response through
`watchForDeadSessionRefusal` (`src/lib/deadSessionRefusal.ts`): a 28000 body
asks `lib/sessionRevoked`, which checks GoTrue before signing out. The caller
still reads its own response. World Hub already watches liveness (every ten
minutes, on visibility and on any /api 401, `src/lib/sessionLiveness.js`) and
its API routes refuse a revoked session before they call a door; Commander
calls none of these doors from a browser.

## 3. A refreshed token renews a live engine socket

The engine re-checks each socket's bearer with GoTrue every five minutes, and
GoTrue refuses an expired token like a revoked one. With one-hour tokens every
table and channel socket would have been closed (4401) and rebuilt each hour.
And the multi-table socket compared raw token strings: after any refresh,
opening one more table tore down the shared socket under every other table.

- Client (`src/lib/socketTokenRenewal.ts`): on `TOKEN_REFRESHED` every open
  engine socket (shared mux, dedicated table socket, channel socket) sends
  `{ type: 'AUTH_RENEW', token }`; the mux treats a token for the same `sub`
  and `session_id` as the same caller and renews instead of tearing down.
- Engine (`server/src/transport/wsHelpers.ts` `renewConnectionToken`, wired
  into the mux, single-table and channel handlers): adopts the token only if
  GoTrue verifies it now for the same user; anything else is ignored, so the
  sweep still closes a dead session; throttled to one verification per 30 s
  per socket. Older engines ignore the message, so the client may ship first.
  The engine half ships through the certified cutover.

Tests: `tests/unit/aRefreshedTokenRenewsEveryEngineSocket.test.ts`,
`server/src/transport/aRefreshedTokenRenewsALiveSocket.test.ts`,
`tests/unit/everyRefusedDoorHandsADeadSessionToSignIn.test.ts`.
