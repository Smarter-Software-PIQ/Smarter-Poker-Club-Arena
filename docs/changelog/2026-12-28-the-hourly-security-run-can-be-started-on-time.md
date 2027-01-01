# The hourly security audit can be started on time (2026-12-28)

GitHub ran the hourly Schema Integrity Audit 5 times on December 27, not 24. Open Claw will start it on the
minute through the `audit-schema-integrity` event this workflow already accepts (World Hub #5051). An event
like that also ran the once-a-day manifest comparison, which the hourly run leaves out on purpose. An event
that says `hourly: true` now leaves it out too. The security, ledger and cashier jobs run on every start.
