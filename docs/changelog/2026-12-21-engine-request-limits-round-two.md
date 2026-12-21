# Engine request limits, round two (2026-12-21)

Yesterday's audit of the engine's own request limits fixed one defect
(`2026-12-20-an-unknown-table-never-enters-the-action-limiter.md`) and left
five proposals, P1 to P5. This builds the ones that are real defects, at the
cause. Nothing here reads who a player is; a horse holds no socket and sends no
HTTP request, so none of it can treat a horse differently. No game timing
changed: no turn timer, time bank, action spacing, deal or animation.

Engine code reaches production only at a certified cutover; the client parts
publish on merge. Each half is safe with the other half's old version (see
"Order of arrival").

## P4. One missed update darkened every open table

**What a player saw.** All open tables going to "Reconnecting" together, after
returning to the page or after one dropped update.

**Cause.** When a table misses one state frame, every update after it is out of
order until a fresh snapshot arrives. `EngineStateClient` sent a RESYNC for
EACH of those updates (`requestResync()` from seven call sites, no pacing). A
page returning from the background drains its whole queue in one task, so that
was dozens of RESYNCs in one instant, per table. The engine counted inbound
frames per socket and closed the socket on frame 31 of one second
(`EngineWebSocketServer.onMessage`). The multiplexed socket carries up to four
tables, so the close took all four.

**How it got in.** The RESYNC-per-gap rule is from the single-table socket,
where one table's burst hurt only itself and the reconnect was the cure. The
multiplexed socket (2026-08-21) put four tables behind the same per-socket
count, and the "bring a returning page to the present in one task" change
(2026-12-10) made the burst instantaneous. Each was right alone.

**Fix, client** (`src/services/EngineStateClient.ts`). A table has at most one
automatic RESYNC outstanding. While it is outstanding (2 s at most) another
out-of-order update sends nothing at once; because the snapshot on its way may
be older than that update, ONE follow-up RESYNC goes out when the snapshot
arrives, or once after the 2 s with no snapshot. A burst of any size is two
RESYNCs, and the table still ends on state newer than its last request.
Deliberate questions are never held: the watchdog, a foreground return, a
purchase refresh.

**Fix, engine** (`server/src/transport/inboundFrameRate.ts`). The steady rate
is unchanged (30 a second). A frame past it is dropped unread instead of
closing the socket. The socket is still closed 4429 when the excess is a flood:
frames past the rate for 5 s without one clean second, or more than 600 in one
second. Dropped frames and flood closes are counted on `/ws-metrics`
(`inboundFramesDropped`, `inboundFloodCloses`).

## P5. A player in many clubs and events kept losing the channel socket

**What a player saw.** Club, lobby, tournament and wallet updates that stopped
and came back on a loop, for accounts subscribed to more than about thirty
clubs and events.

**Cause.** A fresh channel socket has no subscriptions, so on connect, on a
return to the page and every 180 s `EngineChannelClient.replayDesiredState`
re-sent every subscription (a JOIN and the latest presence per club, a JOIN per
tournament and per private topic, the lobby), plus up to 100 queued requests on
connect, in one task. `ChannelWebSocketServer` closed the socket on frame 31 of
a second while its own caps allow 64 clubs and 64 tournaments. The replay after
the reconnect closed it again.

**How it got in.** The replay (2026-08-24) fixed subscriptions that silently
died; the per-user caps of 64 were added later for a different reason; the
frame limit predates both. Nothing compared the three numbers.

**Fix, client** (`src/services/channelReplayPacing.ts`). Everything the channel
client sends by itself goes through one pacer whose numbers are computed from
the engine's rate, imported from `inboundFrameRate.ts`: 10 frames every 500 ms,
two thirds of the engine's 30 a second. Ten frames or fewer leave in the same
task as before. A subscription the player leaves while its replay frame is
waiting is not joined again. A message the player sends is never held.

**Fix, engine.** The channel socket's allowance is computed from the server's
own caps: 64 clubs x 2 + 64 tournaments + 64 private topics + the lobby = 257
frames, plus one ordinary second (30) = 287. It refills at the unchanged 30 a
second. The largest replay the server permits can never close the socket; a
sender that spends the allowance is closed 4429 as before. Nothing is dropped
on this socket, because a dropped JOIN would be a subscription lost in silence.

## P1. The HUD cap was a typed number

**Cause.** The engine typed `PLAYER_HUD_RATE_LIMIT_MAX = 60`; the client typed
its own 60 and 40. The law compared two typed numbers, so both could be edited
together to anything, and the next change of the client's pace could pass every
check and be refused in production (which is what happened before 2026-12-20).

**Fix.** `server/src/shared/playerHudRequestBudget.ts` holds the pace once: 40
automatic reads a minute across every open table, 20 for the viewer's own taps
(the client never delays a tap). The engine's cap is their sum, 60, computed.
The client imports the same file. Not lowered. The law refuses a number typed
into the handler again.

## P3. `/metrics` and `/ws-metrics` built one answer per request

**Cause.** Both are public. `/metrics` renders every Prometheus family and
filters the text line by line; `/ws-metrics` walks every connection. Plain
`/health` got a one-second shared answer on 2026-11-24 after a client storm;
these two were left out.

**Fix** (`server/src/http/sharedPublicAnswer.ts`). A stranger (arrived through
the public proxy, no internal key) shares one answer a second on each route,
with or without a query string. The on-box scrape reads every family, fresh,
exactly as before, and never the stranger's answer or the reverse. `/health`
and `/health?...` are not touched.

## P2. Made-up tokens cost a GoTrue round trip each, without limit

**Cause.** `authenticateRequest` verifies a token not seen in the last minute
over the network and never caches a refusal. The socket paths got a per-address
limit on 2026-12-11; the HTTP routes did not.

**Built: only the certain part** (`server/src/http/failedTokenGuard.ts`). Past
240 tokens that GoTrue definitely refused from one address in a minute, a token
from that address that this engine has never verified is answered as refused
without the round trip, until the minute ends.

- 240 is twice the socket guard's attempts per address. A page whose session
  died sends at most 48 heartbeats and 40 automatic HUD reads a minute with its
  dead token, under 100, until its own session check signs it out.
- A token this engine verified in the last ten minutes is never held back, so a
  seated player behind the same address as a flood keeps playing.
- A check that could not be made (5xx, 429, no status, a thrown error) is never
  counted, so an auth outage cannot lock an address out.
- An address the engine could not learn is never limited. The address is the
  trusted proxy's last hop (`trustedProxyPeer.ts`), never a typed header.
- A held-back token is still looked up as a planted decoy.
- Counted on `/metrics`: `poker_http_failed_token_held_back_total`.

**Not built: caps on the routes themselves.** No number can be set honestly
without production traffic, and a gameplay route must never refuse a real
player or horse. The client's own cadence per route, read from `src/` at this
commit, as the basis for a later decision (x4 = four tables open):

| route                                                         | client caller                                                        | cadence                                                                                  |
| ------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `/heartbeat`                                                  | `TablePage.tsx` interval                                             | every 5 s per table: 12/min, 48/min x4; plus one on seat and on an auto-time-bank change |
| `/action`                                                     | `submitAction`                                                       | per click; already spaced 250 ms per table                                               |
| `/timebank`                                                   | `activateTimeBank`, 2 sites                                          | per click, at most once per decision                                                     |
| `/preaction`                                                  | `setPreAction` via `lib/preActionSync.ts`                            | per checkbox change; a newer change supersedes a waiting retry                           |
| `/sitout`                                                     | `setSitOut`, 12 sites                                                | per click or leave-next-hand                                                             |
| `/addchips`                                                   | `addChips`                                                           | per confirmed purchase                                                                   |
| `/rit`, `/insurance`, `/showhand`, `/discard`, `/rabbit-hunt` | prompts                                                              | once per prompt per hand                                                                 |
| `/reject_rebuy`                                               | `notifyServerRejectRebuy`                                            | once per rebuy prompt                                                                    |
| `/seat_arrival`                                               | `sendSeatArrival`, 3 sites                                           | once per seat taken                                                                      |
| `/away`                                                       | `sendAwayBeacon`                                                     | once per page hide                                                                       |
| `/leave`, `/leave-occupancy`, `/leave-lightning-occupancy`    | leave paths                                                          | per leave                                                                                |
| `/state/:id`                                                  | `getTableState` (missing-decision poller, reconnect) and `wakeTable` | bounded bursts while a decision is missing                                               |
| `/health`                                                     | `useMaintenanceBreak`                                                | on a timer around a break; shared 1 s answer                                             |
| `/hud/*`                                                      | `PlayerHudService`                                                   | 40/min automatic plus taps; capped at 60                                                 |
| `/straddle`, `/post-bb`, `/insurance-preview`, `/actions/:id` | exported, no caller in `src/`                                        | none                                                                                     |

## Order of arrival

- New client, old engine: the client paces under the old limits. Fine.
- Old client tab, new engine: bursts are dropped or absorbed instead of
  closing the socket. Fine. This is why the engine half exists.

## Pinned by

- `server/src/transport/aBurstNeverDarkensEveryTable.law.test.ts`
- `server/src/http/aStreamOfRefusedTokensStopsCostingARoundTrip.law.test.ts`
- `server/src/http/sharedPublicAnswer.test.ts`
- `server/src/shared/playerHudRequestBudget.test.ts`
- `tests/engine-socket-frame-pace.law.test.ts`
- `tests/client-request-pace.law.test.ts` (HUD case tightened)

Two existing tests pinned "frame 31 closes the socket" and were changed with
the behaviour: `EngineWebSocketServer.resyncAndCaps.test.ts` and
`ChannelWebSocketServer.clubRecovery.test.ts`. `tests/unit/privateRecordChannel.test.ts`
handed the replay a second socket object; it now hands it the client's own.
