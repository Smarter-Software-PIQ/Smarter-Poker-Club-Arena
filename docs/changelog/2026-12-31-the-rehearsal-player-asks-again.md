# 2026-12-31 - the rehearsal's player asks again when the door is not open yet

Backup run 52970549144 refused `fa0d6273180f` although its swap passed. The test
player that watches the swap failed with `Backup table socket error`.

**Cause.** The engine answers 404 or 503 before the WebSocket handshake when a
table is not ready to be watched, and the player's client keeps asking. The test
player asked once. Which answer it got on this run was not recorded, so this is
read from the code, not from the log.

**Change** (`server/standby/player-reconnect.mjs`).

- A connection to the new engine that is refused before the handshake is asked
  again every 2 seconds, for 60 seconds from the first refusal.
- If it is still refused, the build is refused with `successor refused the
connection before the handshake, N times`.
- A connection that opened and then dropped still refuses the build at once.
- Closing a connection that never opened no longer makes the test player call
  itself until the stack runs out (seen on Node 22.23.2).
- A pass now reports `refusedHandshakes`, so a build that needed a second try
  says so.

Nothing else about certification changes.
