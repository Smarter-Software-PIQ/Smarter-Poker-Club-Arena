# The ledger days are in git again (2026-12-24)

`docs/attestation/chip-ledger-days.tsv` had stopped at 2026-11-23. The database
had attested 30 more days, so the hourly audit was past its 14 day bound and
failing.

The 30 days, 2026-11-24 to 2026-12-23, are appended. No earlier line is touched:
all 113 days already in the file still match the database, and no restatement
was recorded after them. The appended text was compared with the database by md5.

The cause of the gap is not fixed here. The audit cannot commit, by design, and
asks for a commit on issue #12186, which nothing triages. Routing it to
`operational_alert_events` is a separate change.
