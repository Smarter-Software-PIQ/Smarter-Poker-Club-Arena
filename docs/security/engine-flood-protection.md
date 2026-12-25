# Engine flood protection, and what could sit in front of the engine

Security swarm, 2026-12-11. Code: `server/src/transport/connectionFloodGuard.ts`.
Law: `server/src/transport/aConnectionFloodIsRefusedNotServed.law.test.ts`.

## What the engine now does on its own

`engine.smarter.poker` (engine-01, `5.161.252.33`) is the engine's own Caddy
with nothing in front of it. The Hetzner Cloud firewall `engine-public` admits
only tcp 22, 80, 443 and ICMP, so the container's `0.0.0.0:8080` publish is not
reachable from outside (verified 2026-12-11 from the Ops Mac: 8080, 9090, 9100,
3001 closed; 22, 80, 443 open). Everything a stranger can reach goes through
Caddy to `localhost:8080`.

| Limit                                                                                  | Value                       | Checked                                             | Refusal                                          |
| -------------------------------------------------------------------------------------- | --------------------------- | --------------------------------------------------- | ------------------------------------------------ |
| Upgrade attempts per client address per minute                                         | 120                         | before the token is verified                        | handshake, close 4429 `flood:address_attempts`   |
| Same, far past the limit                                                               | > 480                       | before the token is verified                        | bare `HTTP 429`, `Retry-After: 60`, no handshake |
| Sockets held per client address (table, multi and channel together; upgrading or open) | 100                         | before the token is verified                        | handshake, close 4429 `flood:address_sockets`    |
| Upgrade attempts per account per minute                                                | 60                          | right after the token, before any table access read | handshake, close 4429 `flood:account_attempts`   |
| Messages per socket per second (existing)                                              | 30                          | every frame                                         | close 4429 `rate-limited`                        |
| Frame size (existing)                                                                  | 64 KiB frame, 4 KiB message | every frame                                         | close                                            |
| Sockets per account (existing `MAX_SOCKETS_PER_USER`)                                  | 10                          | after the handshake                                 | close 4429 `too_many_sockets:<n>`                |

The arriving socket is always the one refused; an open socket is never evicted,
because it may be carrying a hand. 4429 is the close code the client already
answers by backing off. Loopback and unknown addresses are never limited by
address, so a proxy that stops forwarding `X-Forwarded-For` cannot lock the room
out (account limits still apply). Caddy v2 replaces a client-sent
`X-Forwarded-For` unless the client is a trusted proxy, so the first entry is the
real peer.

### Why these values

Read-only, 2026-12-11, from the engine's own Prometheus (7 days retained) and
Caddy's journal (48 h): at most **11** socket upgrades from one address in one
minute, **35** engine-wide in one minute, **8** humans seated at once (peak of
`poker_humans_seated`), **135** established TCP connections on the host (peak of
`node_netstat_Tcp_CurrEstab`), worst client reconnect count **7**. Every limit is
at least ten times the peak it bounds, and the per-address socket limit leaves
room for a venue full of players behind one NAT address. The law test pins the
ten-times margin; raise a limit in the same commit as its law if real use ever
approaches it.

### Seeing it and the alert

- `/metrics`: `poker_ws_flood_refused_total{limit,path}`,
  `poker_ws_flood_addresses_tracked`, `poker_ws_flood_alert_firing`.
- A wave (200 refusals, or 10 distinct refused addresses/accounts, inside 5
  minutes) raises one engine alert `ClubArenaEngineConnectionFlood` (warning,
  component `engine-websocket`, page false) through `raiseEngineAlert`, which
  lands in Production Alerts, never a phone. It resolves after 10 minutes with
  no refusal.

### What to do when it fires

1. Read `poker_ws_flood_refused_total` by `limit`. `account_attempts` alone is
   usually one client stuck in a reconnect loop: find the account in the engine
   log (`flood:account_attempts`) and look at its client version.
2. `address_attempts` / `address_sockets` from many addresses is a flood. The
   engine keeps dealing; seated players are untouched. If CPU on engine-01 is
   hot from handshakes alone, the next step is the front layer below, not
   lowering these limits during play.
3. Never restart the engine to clear it. The counters reset every minute.

## Options for a protective layer in front (not built; no DNS changed)

| Option                                                           | What it gives                                                                                                                                                      | What it would need                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Cost / risk                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A. Cloudflare proxy (orange cloud) on `engine.smarter.poker`** | Anycast absorption of L3/L4 floods, L7 rate-limit rules per path (`/ws/*`, `/action`), bot management, WebSockets supported on all plans                           | Move the `smarter.poker` zone's nameservers to Cloudflare (or a CNAME setup on Business plan); enable WebSockets; set SSL mode Full (strict) with the existing Caddy certificate or a Cloudflare Origin CA cert; restrict the Hetzner firewall `engine-public` 80/443 to Cloudflare's published ranges (keep 22 as is); make the engine read `CF-Connecting-IP` (or have Caddy `trusted_proxies` Cloudflare ranges so `X-Forwarded-For` stays the real client) - otherwise every player shares a few Cloudflare addresses and the per-address limits above would trip; confirm the World Hub (Vercel) and native apps reach the engine only by hostname | DNS move is the big step and touches every smarter.poker record; WebSocket connections are long-lived and Cloudflare restarts them on its own deploys (clients already reconnect). Free/Pro plans are enough for DDoS absorption; rate-limit rules beyond the free one need Pro/Business |
| **B. Hetzner Load Balancer (LB11) in front of engine-01**        | Hides the engine's address once the firewall admits only the LB; health checks; TCP or HTTPS service; a place to add a second engine later                         | Create LB in the same location, private network between LB and engine-01, target engine-01 by private IP, service tcp 443 passthrough (Caddy keeps TLS) with PROXY protocol on so Caddy sees the client address (`listener_wrappers { proxy_protocol }`), then repoint `engine.smarter.poker` A/AAAA to the LB and restrict `engine-public` 80/443 to the private network                                                                                                                                                                                                                                                                               | About 6 EUR/month. Gives no meaningful L7 protection and only Hetzner's standard network DDoS filtering (which the server already has); its value is hiding the origin and future capacity, not flood filtering                                                                          |
| **C. Keep the origin, tighten Caddy**                            | Per-IP request rate limits for HTTP routes (`/action`, `/health`) with the `caddy-ratelimit` module, and an internal-only matcher for `/metrics` and `/ws-metrics` | A custom Caddy build (xcaddy) on engine-01 with the module, through the host-config route and a cutover (Caddy reload, not an engine restart)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Smallest change; does nothing against volumetric floods                                                                                                                                                                                                                                  |
| **D. Origin hiding only**                                        | Stops direct-to-IP attacks once a proxy exists                                                                                                                     | After A or B: rotate engine-01's public IPv4 (Hetzner primary IP swap) since `5.161.252.33` is public in this repo's history                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Requires A or B first                                                                                                                                                                                                                                                                    |

Recommendation: **A** is the only option that absorbs a real flood. Do it as one
planned change outside play peaks: Cloudflare zone import, compare every record,
switch nameservers, then proxy `engine.smarter.poker` only after the engine
reads `CF-Connecting-IP` (a one-line change to `extractClientIp` plus a law), then
narrow the Hetzner firewall. **C**'s `/metrics` restriction is worth doing on its
own: `/metrics` is public today by design (`isPublicStranger` withholds the
seat mix), but fleet counters are not something a stranger needs.
