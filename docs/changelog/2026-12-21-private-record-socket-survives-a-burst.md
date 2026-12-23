# 2026-12-21 - The private-record gateway socket survives a burst

## What a player saw

On the Stats page with all clubs selected, or at the moment the engine socket dropped (every three-hourly
cutover) and every private record failed over to the gateway at once, a player in more than about thirty
clubs saw every live record go to "unavailable" together, on the one socket that exists for the moment the
engine is away. The client reconnected and the same burst could close it again.

## The cause

`server/src/transport/PrivateRecordGateway.ts` counted inbound frames in one-second windows and closed the
socket 4429 on frame 31 (`PRIVATE_RECORD_RATE_LIMIT = 30`), while `PrivateRecordSubscriptions` lets one
socket hold 64 topics. The gateway's client is an `EngineChannelClient` (built in
`src/services/PrivateRecordTransport.ts` from `VITE_PRIVATE_RECORD_FALLBACK_URL`, set in the publish
workflows), and it sends one `JOIN_PRIVATE_RECORD` per topic:

- `src/pages/stats/StatsLiveRecords.tsx` mounts one `member-record` subscription per club (plus agent-role
  clubs) in one commit; each `onPrivateRecord` goes straight onto an open socket through `send()`;
- `src/services/PrivateRecordFailover.ts` starts the standby (gateway) subscription for every topic in the
  same task when the primary engine socket reports every record not ready (`setStatus` loops over all
  listeners);
- on every (re)connect the client replays every topic. Since #13866 that replay is paced at two thirds of the
  shared rate, but tabs that loaded before #13866 still replay in one task (the static origin keeps old
  assets on purpose).

## How it got in

#13866 replaced the fixed 30-a-second close on the engine's table and channel sockets with the shared
`inboundFrameRate.ts`, and explicitly left this third socket out. The gateway is a separate process with its
own copy of the old rule, so nothing tied its limit to the caps it enforces.

## The fix

The gateway now uses the channel rule from the shared `inboundFrameRate.ts` (no second limiter): an
allowance `PRIVATE_RECORD_INBOUND_BURST = channelInboundBurst(PRIVATE_RECORD_MAX_TOPICS_PER_CONNECTION)`
(64 + 30 = 94 frames), refilled at the unchanged steady 30 a second. Nothing is dropped, because a dropped
JOIN would be a record that stops updating in silence. Only a spent allowance (a flood) closes the socket,
still 4429 `record frame limit`. The client needed no change: its replay already goes through
`channelReplayPacing.ts`, and the server allowance covers the unpaced mount and failover bursts up to the
topic cap.

## Hardening

`server/src/transport/aBurstNeverClosesThePrivateRecordGateway.law.test.ts` (red on the old code, 5 of 6
cases; green on the new) pins the computed allowance, the 64-topic burst being kept and fully answered, and
the 4429 close for both a one-instant flood and a sustained over-rate sender. The existing flood case in
`PrivateRecordGateway.test.ts` now sends one frame past the allowance instead of 31.

Nothing here reads who the player is; the rule is per connection.
