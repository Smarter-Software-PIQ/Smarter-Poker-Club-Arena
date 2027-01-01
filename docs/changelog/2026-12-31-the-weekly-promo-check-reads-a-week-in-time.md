# The weekly promo check reads a week in time (2026-12-31)

The Sunday night preview and the Monday owner summary both ask
`fn_ca_promo_untracked_leak_check` for a whole week. It looked up each credit in
`ca_promo_play_through_grants` by `source_ledger_id`, a column with no index, so it read all
120,586 grants for every credit and passed the 2 minute limit. Both jobs were added on December 28
and had not run yet; the first run would have failed silently. The migration adds the index.
`tests/promo-grants-are-found-by-their-payment.test.ts` keeps it.
