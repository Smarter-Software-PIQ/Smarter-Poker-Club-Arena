# tests/cron-roster-hourly-io-headroom.law.test.ts

`docs/attestation/cron-roster.tsv` must keep heavy hourly I/O watches at least 5 minutes away from `spin_unpaid_check` (:27) and stack at most 3 hourly jobs on any single minute.
