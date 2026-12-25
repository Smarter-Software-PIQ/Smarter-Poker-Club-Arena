# The ledger anchor audit told nobody

**Found 2026-12-24.** `docs/attestation/chip-ledger-days.tsv` had stopped at 2026-11-23.
The hourly audit in `schema-manifest-refresh.yml` noticed, and wrote it on GitHub issue
#12186, which had 100 comments by then. `operational_alert_events` had received nothing,
so nobody worked on it. #14310 adds the thirty missing days.

**Cause.** The audit's only outputs were a red job and two GitHub issues.

**Change.** `scripts/ci/ledger-anchor-alert.mjs` records the audit's verdict in the store:

| Verdict                                     | Alert                    | Severity |
| ------------------------------------------- | ------------------------ | -------- |
| recorded days are not in git                | `LedgerAnchorBehind`     | warning  |
| a day already in git now hashes differently | `LedgerAnchorChanged`    | critical |
| neither                                     | closes whichever is open |          |

An audit that could not read the database records nothing and stays red. It is never
reported as a changed ledger. A store that does not answer fails the step.

Migration `20261224211933` gives the source an alert class (`money_integrity`).
