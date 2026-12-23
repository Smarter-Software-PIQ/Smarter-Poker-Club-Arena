# The Rehearsal Player Sits Where Hands Are Dealt (2026-12-23)

**Symptom.** Backup certifications were refused with `player_session_unavailable`
before the engine swap they judge had started: 1 on December 18, 1 on the 19th,
then 5 a day from the 20th. On the 23rd it refused `8da27c2388b1` and held a
finished engine fix out of the 01:00 cutover.

**Cause.** The rehearsal signs in as one seated player and picks the table with
the most hands in the last five minutes. A Lightning host table is halted
(`tables.dealing_halted_reason = 'lightning'`) while its Cluster plays Lightning
in private rooms, but every Lightning hand is recorded against it. Read on the
Backup copy: 54 and 52 hands on the two host tables, 7 on the next table. Read
on production at 20:30 Chicago: 51 and 50, then 13. So whenever a Cluster was in
Lightning, the rig chose a table whose own socket has no hand to show.

**Fix.** The pick leaves out a table whose dealing is halted.

**With #14105.** That change picks another player when the first has left the
seat, and logs what the witness saw. A Lightning host's player has not left, so
it would still refuse; this one keeps that table out of the pick.

**What this does not say.** Which table each past refusal had picked was never
recorded, so the share of the 22 that this explains is not proved. #14105's
log names it from here.
