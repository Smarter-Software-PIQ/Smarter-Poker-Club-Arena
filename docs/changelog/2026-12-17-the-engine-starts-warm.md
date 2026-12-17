# The Engine Starts Warm, And A Count Read Keeps Its Socket

## What Was Reported

Over-budget cash hands on December 17, 2026 were read as a cold engine after each restart: 8.4 s at the 6:00 AM Chicago reopening, 2.3 to 2.9 s at the 7:00 and 7:10 AM cutover. The brief was to warm the engine (database connections, the event bulkhead's transit floor, first-hand data) before it takes its first hand.

## What Was Measured

Engine boots are visible in the Supabase edge logs as the boot warm-up's four probes. On December 17 the engine booted at 01:00:35, 10:00:34, 13:00:22 and 19:00:37 UTC (7:00 PM December 16, 4:00 AM, 7:00 AM and 1:00 PM Chicago).

- The three cited hands were not first hands after a boot. The 8.4 s all_in_showdown is the window ending 6:20 AM Chicago, two hours and twenty minutes after the 4:00 AM boot. The 7:00 AM fold window (6:55 to 7:00) closed 22 seconds before the 7:00:22 boot, on the old engine. The 7:10 cash_bust window is minutes 5 to 10 after the maintenance break, the wave that PR #13540 traced to held departures and fixed.
- In the fifteen minutes after each boot, 3 of 142 graded cash hands ran over budget (2.11 percent) against 131 of 4,888 for the rest of the day (2.68 percent). Tournaments: 3.57 percent after boots against 2.86 percent, but the excess belongs to the evening build-up (the window before the 19:00 boot ran 4.9 percent).
- Database time (x_envoy_upstream_service_time) of the hand-path calls in the first two minutes after the 19:00 UTC boot was at or below steady state: tables 10 ms against 5 ms median, player_session_live 3 against 3, hand_number_state 5 against 7, table_seats 8 against 11. The slow calls at boot are the boot's own hydration (hand_history, horse_mind_pairs, horse exact profiles, GTO pages), which finishes before tables deal.
- TLS ends at Cloudflare's Ashburn site (colo IAD, 47,123 of 47,123 engine requests 19:05 to 19:15 UTC), in the same metro as the engine. A cold socket costs one local TCP and TLS handshake, a few milliseconds, not the 100 ms trip to Oregon, which Cloudflare's own connections carry.
- The event bulkhead's transit floor applies to tournament calls only (a cash hand carries no event key), and it fails toward the old, stricter bounds; it is measured from the first 50 tournament answers, under a second of play. Seeding it was left out: nothing measured points at it, and its admission rules belong to PR #13527.

So the engine does not start cold in any way that reaches a hand's budget, and no warm-up gate was added to the cutover's readiness: it would lengthen every cutover for no measured gain.

## What Was Broken

Reading the warm-up that does exist turned up a real defect. undici, Node's HTTP client, closes the connection after every HEAD request it sends (client-h1.js sets kReset for HEAD, undici issue 258).

1. The boot warm-up added on December 16 (Wave 7B, #13477) sent four `HEAD /rest/v1/` probes. Each warm socket was closed the moment it answered, so the warm-up warmed nothing: proven on the real pool, the first three calls after a HEAD warm-up opened three new connections.
2. Every supabase-js count read (`.select(col, { count: 'exact', head: true })`) is a HEAD. The engine sends about 3,170 an hour (edge logs, 18:00 to 19:00 UTC: tournament_players 2,132, hand_history 483, rake_records 200, tournament_participant_funding_receipts 130, wallet_transactions 129, engine_recovery_events 58, table_seats 30, cash_game_waitlist 5). Each threw a warm socket away, so the next call on the pool paid a fresh handshake, about one a second all day: the churn incident 1e532243 Phase 6 built this pool to end.

Why it was missed: the keep-alive pool and its warm-up were tested with a fake fetch and a fake dispatcher, which cannot show what the real pool does with a socket after a HEAD.

## The Fix

- `createSupabaseKeepAliveDispatcher` (server/src/services/supabase/client.ts) builds the pool from `keepSocketsAcrossHead`, a subclass of undici's own Agent that sets `reset: false` on a HEAD request that asks for nothing else. A request's own reset is applied after undici's HEAD rule. Supabase answers through Cloudflare, which never sends a body on a HEAD answer, and undici already parses an answer to HEAD as bodiless whatever its Content-Length says. Only this pool, only HEAD; requests and answers are unchanged.
- `warmSupabaseKeepAlivePool` probes with `GET /auth/v1/health` (SUPABASE_KEEP_ALIVE_WARM_PATH) and reads the answer to the end. It is a few bytes, on the same origin and so the same pool, and it never reaches Postgres or the data API's pre-request hook. `GET /rest/v1/` was not an option: it builds the whole OpenAPI document (2.3 s median at the edge).
- The warm-up still runs where it did: awaited in performStart before the leadership claim, under its 2 s deadline, on every start path (leader, standby, handoff successor and its takeover, which runs performStart again). The cutover's readiness therefore cannot pass before it.

## Hardening

theEngineStartsWarmAndNeverWaitsOnAColdDatabase.law.test.ts runs Node's real fetch and undici pool against a real local HTTP server:

- after the warm-up the first calls after boot open no new connection, and /health's pool statistics still read the pool;
- without the warm-up the first calls are what open the connections;
- six mixed count reads and calls cost one connection on the engine pool and four on a plain undici pool, with identical statuses, Content-Range counts and bodies;
- a database that accepts the connection and never answers holds the warm-up only for its deadline;
- the probe is never HEAD and its body is read, the deadline is 2 s, and every start path awaits the warm-up before renewLeadership, the standby stand-down and any table work.

The law fails on the code before this change (HEAD probes; seven connections where four were warm). Registered in docs/laws.d/the-engine-starts-warm-and-never-waits-on-a-cold-database.md.

## Not Verified Yet

The engine change ships with the next certified engine cutover. After it, the engine's /health keep-alive statistics should show a steady connected count instead of churn, and edge logs should show four `GET /auth/v1/health` probes at each boot in place of the HEAD probes.
