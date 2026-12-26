# A chip count fits the chips the room issued

**What broke.** Club JAQK's Noon Turbo of December 22 showed 539,400 chips. The room had issued 211,400: 14 entries of 15,100, no rebuys. Seven stacks had been typed in by hand within a minute, and each was saved.

**Why nothing stopped it.** Commander saved every count and, from December 24, warned afterwards that the total was high. A warning cannot be a refusal there, because a correct count also runs high half way through: the first big stack goes in before the players who lost those chips are counted.

**The rule.** The players counted in this round (the last 30 minutes) cannot hold more than was issued. When every live player is counted, the total cannot come up short either. Rounding is allowed for: 1 percent, or 100 chips a player counted. It is a trigger on `commander_tournament_entries`, so every screen, tablet and route meets it.

**On the screen.** The count is not saved, and the room reads "The Players Counted So Far Hold 260,700 Chips, But Only 211,400 Were Issued. Recount, Or Give A Reason To Save It." Staff can save it with a reason, which is kept on the entry and in the audit log. A dealer's tablet or a player's phone cannot. The screens are in smarter-poker-commander.

**Checked on the counts production still holds.** 5 of the 7 Noon Turbo counts are refused. None of the other 13, in two events, is.

**Not touched.** The Noon Turbo keeps the counts its room gave it.

**Proof.** `scripts/ci/test-commander-chip-count-postgres.py` replays that event without and with the migration, and runs in Incident class proofs.
