# The running Diamond supply is compared with the register every hour (2027-01-01)

**What was missing.** The Diamond register's own trigger keeps a running total (`smarter_private.diamond_supply_parts`), and new register rows are stamped from it. Nothing compared it with the register. Only a direct write by the database owner can part the two: a session in replica mode, which skips the trigger, the trigger switched off, or a hand edit. None has: on January 1 both said 137,138,417.

**What changed.**

- **The hourly Diamond trial balance compares them**, in one statement. A difference, a lost opening row, or a comparison that failed is one warning to the agents, closed by itself when they agree again. It never reaches the owner or a player, and it cannot cost the trial balance its own findings.
- **The register refuses a write in replica mode**, with the same always-on guard `chip_ledger` and `club_members` have.
- **The running total is kept short.** It had one row for every connection number that ever wrote: 29,375, for 80 open connections. After an hour that agreed, the rows of ended connections are added into the opening row, at most 10,000 an hour. A row that is held is left for the next hour, so no writer waits for it.

**Proof.** `tests/unit/theRunningDiamondSupplyIsCompared.pg.test.ts` plays production's own hourly watch on PostgreSQL, with eight writers running beside the comparison and the fold.

**If the warning opens.** Somebody wrote past the trigger. Find that write first. The register is the truth: then set the opening row (`writer_pid = 0`) so that the two agree. No balance reads the running total.
