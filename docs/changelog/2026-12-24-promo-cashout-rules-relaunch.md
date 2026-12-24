# Promo cashout rules, database first

Relaunch of #14220, which #14242 rolled back after its client asked for Terms production could not record (4:15 AM Central, December 24).

What broke, and what stops it now:

- **It could not install.** It re-locked 421 unlocked gates, which `ca_promo_profit_gate_final` refuses, and its self-test scanned live rows for longer than the install allows. The re-lock is gone. Unlocked winnings stay unlocked. The two scans take about 50 ms on production.
- **The idle expiry made winnings cashable.** It cleared the lock and left the chips. It now returns the chips to the fund that gave the promo, through one ledger leg. Idle days count from launch, because the earlier Terms said these winnings do not expire.
- **Nothing called the heater alert or the expiry.** The 15 minute promo expiry job now calls both.
- **It froze depositors' own chips.** Any open promo refused every cashout: 7 depositors, 7,211 of their own chips, over 858 locked. The full block is now for players who never deposited.
- **Cluster review blocked players the agent's card did not mark.** Both now treat it as a Promo-Only rule.
- **Referral rakeback of a few cents counted as a deposit.** It no longer does.
- **It altered a table hands read as they save.** Policy has its own table.

Proof: `scripts/dev/rehearsals/20261224142022_promo_only_cashout_rules.verify.sql` acts every rule out through the real cashout door, on a scratch PostgreSQL 17 restored from production's schema.

The client and Terms follow in a separate pull request, after both files are read back on production.
