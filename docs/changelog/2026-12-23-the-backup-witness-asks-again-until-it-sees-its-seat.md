# The Backup Witness Asks Again Until It Sees Its Seat (2026-12-23)

Four Backup certifications refused an engine build with `player_session_unavailable`: `e75717e9`, `bd65fba9`,
`7a81ed45` and `2cf41eff`. `7a81ed45` was certified later the same night, unchanged.

**Defect.** The engine sends one whole SNAPSHOT when a socket connects and only DELTAs after it. The rehearsal's test
player (`server/standby/player-reconnect.mjs`) asked for another snapshot only after it had already seen its seat. If the
first snapshot did not show the seat, it waited in silence until `start_player_witness` gave up at 45 seconds.

**Fix.** It now sends RESYNC every two seconds until it sees its seat, on both engines. Before the switch it gives up at
40 seconds and says what it saw. The refusal carries those words as `witness`: no seat to pick, no session issued, session
too late, no snapshot, or not at the seat.

**Not proven.** The logs of the four runs do not say which case each one was. The timing fits a full 45 second wait. If the
refusals continue, the certificate now names the case.

**Unchanged.** A witness that does not start still refuses the build. No wait is longer and no check is removed.
