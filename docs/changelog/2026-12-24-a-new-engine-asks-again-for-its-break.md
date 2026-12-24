# A new engine asks again for its break (alert 463531)

The 01:00 Central cutover on December 24 to `5bcc0d6b9` failed and rolled back.
The sealed engine `7bb671c9b` came back and hands resumed at 07:05Z.

**Cause.** A new engine that boots inside a break claims the break row with
`fn_claim_engine_maintenance_break`. That door takes the maintenance writer lane
exclusively and waits at most 250 ms for it. At 07:01:39Z the lane was busy, the
door answered `maintenance writer lane lock_not_available`, and the claim was
the one write of that row with no second try. The boot ended with
`GameServer.Fatal_error` and the release was refused at `observe`.

The announcement save met the same refusal at 18:58:00Z on December 23 and
06:58:00Z on December 24 and simply tried again.

**Fix.** `MaintenanceBreak.claimPersistedState` retries a lock timeout or a lost
connection every 1.5 s for up to 20 s, always offering the same ownership token.
Another owner and a deliberate refusal are never retried. A lane that never opens
still refuses the boot.

Law: `server/src/maintenance/aNewEngineAsksAgainForItsBreak.law.test.ts`.
Evidence: `docs/production-alerts/evidence/engine-release-claim-lane-busy/README.md`.
