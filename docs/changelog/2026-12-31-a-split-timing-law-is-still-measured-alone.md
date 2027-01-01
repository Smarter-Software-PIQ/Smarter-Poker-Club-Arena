# A split timing law is still measured alone (2026-12-31)

`aTurnCallAgainstAnAllInIsFinalHasNoSlowTail` turned main red and failed an engine release check. Splitting a cost law that morning had taken it off the list of tests that run alone, and it read each decision three times in a row, so one stall spoiled all three.

It now spreads its readings over three rounds on the shared meter. `timingLaws.ts` also recognises a test that keeps the fastest of its own readings. Both limits are unchanged. Evidence: `docs/production-alerts/evidence/slow-tail-timed-on-a-busy-machine/`.
