# A converted player who never opens Lightning keeps the five-minute clock (2026-12-18)

This is the server half of the 2026-12-17 Lightning conversion incident. The
client half (the tab that did not follow its seat into the Lightning room) was
PR #13647, recorded in
`docs/changelog/2026-12-17-a-lightning-conversion-keeps-its-players.md`.

It is an engine change. It goes live only at a certified engine cutover, not
when it merges.

## What actually happened (production rows, read-only)

- 2026-12-17, 20:59:36 Chicago: a person seated in a Must Move cash game was
  converted into the Lightning pool (`fn_cash_cluster_commit_lightning` opened
  their pool session). Their browser stayed on the ANCHOR table socket and
  never opened the Lightning room socket.
- The pool slot then sat open and idle for 46 minutes: 0 hands. Nothing removed
  them until the anchor socket itself dropped at 21:42:52. The database reaper
  exited the session three minutes later with `disconnect_expired`.
- 2026-12-11: one earlier case, a person who sat 0 hands for about two hours
  until `disconnect_expired`.

The owner's rule is that a player may be away or sitting out for at most five
minutes before being removed from the table
(`DisconnectEngine.SITOUT_MAX_MS = 5 * 60 * 1000`).

## The cause

Two rules, each correct alone, had no upper bound together.

1. `LightningPresence.ts`, since 2026-10-26 ("present in the room"): a person
   seen live only on their anchor table (`inputDevice: false`) is `unknown` for
   MATCHING. They are withheld from every deal.
2. `LightningRegistry.ts`, the presence door (`hasOtherActivePresence`,
   `isPlayerConnectedAnywhere`, `engineAnchorPlayerAbsent`,
   `connectedAtAnchor`): a player an anchor engine still sees connected is
   never reported `disconnected`, and `LightningPresenceReporter.ts` only
   speaks on a ROOM socket transition. So
   `lightning_pool_session.disconnected_at` was never stamped and the reaper
   (`fn_lightning_reap_expired_disconnects`, `disconnect_timeout_ms` 180000)
   never started its clock.

"Withheld from the deal" plus "the reaper's clock held off" lasted for as long
as the tab stayed open. A client that never opens the room (a stale cached
bundle, a failed handoff) held a seat and chips in limbo.

The 2026-12-12 rule (`reportAbsentLightningPlayersWithoutSocket`) covers the
opposite case only: a player with no socket anywhere.

## The fix (in the engine; no sweep, no cron, no SQL, no migration)

The anchor-only state is now bounded by the five-minute rule.

- `server/src/lightning/LightningAnchorOnlyClock.ts` (new, pure): times one
  continuous anchor-only stretch per player per Cluster. The grace is derived,
  `max(0, DisconnectEngine.SITOUT_MAX_MS - disconnect timeout)`. The engine is
  not told a Cluster's own `disconnect_timeout_ms`, so the default 180000 is
  used: stamped at 2 minutes, reaped at 5.
- `LightningPresence.snapshot()` gains `anchorOnly`: players with a positive
  CONNECTED observation that is not their seat's device, whose seat's device
  does not say connected, and who are not quarantined. Matching is untouched;
  `pDisconnected` is untouched.
- `LightningRegistry` gains `isPlayerAnchorOnly`, `observeAnchorOnlyPlayer`,
  `clearAnchorOnlyPlayer`, `restartAnchorOnlyClocks` and
  `reportAnchorOnlyPlayerOverdue`. The report goes through the SAME presence
  reporter a closing room socket uses. The reaper then applies its ordinary
  timeout and exits the session by its existing path (owed hit-and-run hands,
  responsible gaming, restrictions and frozen Clusters are handled there as
  before). A room socket that arrives is the ordinary `reconnected` transition.
- The driver is the parked anchor pass:
  `ServerTableEngineDealing.reportLightningPlayersConnectedOnlyAtTheirAnchor`,
  called from `passWhileDealingHalted` right after the 2026-12-12 rule. It
  looks at every seat this engine sees connected, asks the registry, and
  reports a due player only when the database still shows an open, unstamped
  pool session for them. `GameServer` wires the port.

### What the clock will not do

- One rule for every player, no horse identity read. A horse's input device is
  its anchor engine, so it is connected on its own device and is never
  anchor-only.
- Unknown is not anchor-only. The clock starts only on a positive observation
  (connected at an anchor on a socket that is not the seat's device). A player
  nobody has reported on yet is never timed (the 2026-10-17 boot pass stamped
  54 seated horses by reading "no report yet" as absent).
- A presence read that throws stamps nobody and restarts the stretch.
- A quarantined seat (the 2026-12-15 cashout veto) is never stamped by it.
- In memory, per process, never persisted. An engine restart starts it over.
- One report per continuous stretch. A reconnect confirmed by the database
  while the player is still anchor-only restarts the clock from that moment. A
  report the database never confirmed is stated again after another full grace,
  and only if the session is still unstamped.
- A platform freeze restarts every clock, and a stretch nobody watched for a
  whole grace starts over: a maintenance break never runs it down.
- Never during a conversion, and never for a seat that is leaving, busted,
  blinded off, or sat out with the seat row and the engine agreeing (the
  sit-out clock already runs the same five minutes on that seat).

## Hardening (why it cannot come back)

- `server/src/lightning/aConvertedPlayerWhoNeverOpensLightningKeepsTheFiveMinuteClock.law.test.ts`
  (registered in `docs/laws.d/`): grace plus the default disconnect timeout is
  `DisconnectEngine.SITOUT_MAX_MS`, the default matches every migration that
  defines it, the grace is derived in source, no horse identity is read by the
  clock, the registry rule or the driver, the dealing loop runs the parked pass
  which runs the driver, `GameServer` wires the port, and the incident is
  replayed on a parked anchor engine with the real registry and reporter.
- `server/src/lightning/LightningAnchorOnlyClock.test.ts`: the clock, the
  snapshot field and the registry methods, one case per rule above.
- `server/src/lightning/LightningPresentInTheRoom.test.ts` and
  `server/src/engine/aLightningAnchorReportsAbsentPlayersWithoutRoomSocket.law.test.ts`
  keep their old assertions (true inside the grace) and now state the bound.

## Not changed

Who is dealt. The reaper, its timeout and its exit path. The sit-out clock. The
boot reconciliation, which still stamps nobody an anchor sees live.
