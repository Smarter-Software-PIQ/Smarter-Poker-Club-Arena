# A rehearsal player who moved is picked again

**What happened.** On December 22, 2026 four engine candidates in a row were refused in a rehearsal, three of them as `player_session_unavailable` (Backup runs 51226153996, 51238828447, 51245875925; run 51256224468 was refused the same evening in a rehearsal, its cause not read here). The same engine code (`7a81ed455`) passed both directions an hour after it was refused.

**Cause.** The rehearsal signs in as one seated player and must see that player at the table before anything is swapped. The engine sends one snapshot on connecting. If the player was not in that frame, nothing was asked again, the rehearsal waited out 45 seconds in silence and refused the build. In the two runs whose times were read, the refusal came 45 seconds after the pick with the sign-in check healthy. The log did not say what the player saw, so that the seat had emptied is the best reading, not a proven one.

**Change (`server/standby`).**

- The player asks for a fresh snapshot every two seconds, for 30 seconds, then says what it saw. That line is now in the certification log.
- If the copy reads the seat as left twice, another player at another table is picked, three at most.
- A seat still held that the engine does not show, a refused sign-in, a dropped socket or an unreadable copy still refuses the build at the first attempt.
