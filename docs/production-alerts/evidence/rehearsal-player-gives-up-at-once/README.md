# Rows 466606, 466607, 466608

Backup run 52970549144, candidate `fa0d6273180f`, 2026-12-31. From the `certify` job log:

- 13:44:22Z rollback rehearsal ok (18 s adoption).
- 13:52:05Z forward swap: `swapItself: pass`, `cause: player_witness_failed`, `witness: Backup table socket error`, live 12 s after the stop, frozen 300 s, 35 seats.
- 14:34:40Z the clean ancestor `f392cbff7dae` certified against the same serving build with the same witness script.
- The certify logs of the 120 most recent Backup runs were searched. 17 of them hold 34 passed rehearsals, and this is the only witness failure.

Not established: which answer the engine gave, or whether the socket had opened. The witness did not record it and the engine log tail does not name it. It is read from the code that the engine answers 404 or 503 before the handshake for a table that is not ready, that the player's client keeps asking, and that the witness did not.

## Tests

`node --test server/standby/player-reconnect.test.mjs`: 15 pass on Node 20.20.2, 22.23.2, 22.24.0 and 24.

On Node 22.23.2, with the retry taken out (the behaviour before this change):

```
not ok 10 - a handshake the successor refuses at first is asked again, and counted
not ok 12 - a successor that never takes the player back is still refused, by name
# pass 13
# fail 2
```

With a dropped connection wrongly treated as a refused handshake:

```
not ok 14 - an error after the connection opened is not a refused handshake
# pass 14
# fail 1
```

The first push of this PR failed the same two tests in CI, on Node 22.23.2. Closing a socket that never opened reports another error from inside `close()`, so `finish()` called itself until the stack ran out. The error handler is now cleared first. Without that line the two tests fail again on 22.23.2.
