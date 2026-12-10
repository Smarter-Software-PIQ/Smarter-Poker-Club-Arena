# 2026-12-09: A Probe Path Reset Is Not An Engine Outage

## What Happened

From 10:34 to 12:15 Chicago on December 9 the outside engine watch
(`fn_ca_engine_crash_watch_tick`, pg_cron on the database host, AWS us-west-2)
paged EngineUnreachable seventeen times: `ca_engine_crash_events` 52 to 68,
incidents 09a9d689, f48fc7d8, f51dd8e5, 6d1dec3e, 9172ef5f and 6ed4c2fa among
them. Every failed read was `OpenSSL SSL_connect: SSL_ERROR_SYSCALL` after 76 to
98 ms. Every outage ended with the same instance 1-459e1022 (release bc3357af)
answering with continuous uptime, and its table leases never went stale.

## Evidence

- engine-01 (Inspect Engine Restart Evidence runs 48356069520, 48368384882,
  48403941814, 16:15 to 18:20 UTC): the Caddy unit journal wrote no row; TCP
  listen overflows and drops were 0; retransmits under 0.5/s; CPU busy under
  7 percent; the engine's local scrape never missed a sample; no Docker events.
- Timing: an OPTIONS that engine-01's Caddy answers itself takes 251 ms from the
  database host (six reads, 248 to 254 ms), so one round trip to engine-01 is at
  least 63 ms. A reset sent by engine-01 in answer to the ClientHello arrives at
  least two round trips (126 ms) after the connect began. The failures completed
  in 76 to 98 ms, within about 15 ms of the TCP connect: they were produced by
  the network beside the prober, not by engine-01.
- In the same window the World Hub's login probe (Vercel) could not reach
  `auth.smarter.poker`, which is Supabase behind Cloudflare and has nothing to do
  with engine-01, and its table socket probe and the GitHub-hosted e2e run saw
  intermittent failures to the engine. Real player traffic carried on: hands kept
  dealing (tables dealing rose from 5 to 33), client error events in the 17:00
  UTC hour were 3, and table-socket-probe samples reached snapshots throughout
  17:38 to 18:23 UTC.
- DNS for `engine.smarter.poker` (Vercel DNS, A 5.161.252.33) is unchanged since
  August. No engine, Caddy or monitoring deploy ran in the window.

Root cause: a cloud egress / transit path event outside Club Arena's
infrastructure cut the prober's new TLS connections; the watcher could not tell
that from engine-01 refusing it, so it reported a blind probe as an unreachable
engine.

## The Fix

Migration `20261210053624_a_probe_path_reset_is_not_an_engine_outage.sql`:

1. `smarter_private.ca_engine_probe_reset_near_prober(status, error, elapsed_ms,
path_rtt_ref_ms)`: true only for a TLS-phase failure (curl reached
   SSL_connect) with no HTTP status, faster than half the reference round trip.
2. The tick times one Caddy-answered `OPTIONS https://engine.smarter.poker/health`
   every five minutes after a healthy read; the step keeps the lowest of the hour.
3. While an episode has a near-prober reset, has never had two unattributed
   failures in a row, and the engine's leases are under 30 seconds old (read on
   every failed tick), no outage is declared. Two unattributed failures in a
   row, or a stale lease, declare it on that tick from the same `down_since`,
   exactly as before. (One slow sample does not decide: four December 9
   episodes opened with a 195 to 1136 ms read, then only 76 to 98 ms resets.)
4. Blind episodes are kept in the append-only
   `smarter_private.ca_engine_probe_path_events`.

## Hardening

`tests/a-probe-path-reset-is-not-an-engine-outage.law.test.ts` pins the narrow
attribution, the lease guard, the untouched outage page and outcome record, the
Caddy-only reference read and the full connection timeouts, and refuses a later
migration that drops any of it.
