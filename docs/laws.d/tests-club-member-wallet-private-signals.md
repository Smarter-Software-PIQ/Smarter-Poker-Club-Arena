# tests/club-member-wallet-private-signals.law.test.ts

Verifies that `20261221203954_club_member_wallet_private_signals_and_owner_snapshots.sql`
passes all static migration CI gates (single-transaction shape, ordinary 12s
install budget, hot-table zero-lock rule, Wave 2 intra-transaction deduplication
guards, security lint, function probes, preimage MD5 pins, runnable `@live-proof`,
and `schema-manifest.d` registration) and passes native PostgreSQL 17
fails-before / passes-after behavioral execution for `club-roster-wallet:<club>`
deduplicated private invalidations, monotonic `tx_seq` owner-only
`profile-account:<user>` `wallet_snapshot` delivery, and financial write safety
under transport outages.
