# tests/a-signed-in-entry-moves-the-ladder-and-a-deadlocked-payment-retries.law.test.ts
A browser registration refreshes the provisional ladder at the MTT paid depth (15% since 2026-10-29; the 12.5% of 2026-10-21 is superseded) (the registered-contract guard admits only the derived ladder), and a bust payment that loses a deadlock retries inside its own transaction.
