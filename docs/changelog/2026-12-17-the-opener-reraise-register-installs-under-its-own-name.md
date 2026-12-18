# The opener re-raise register installs under its own name (2026-12-17)

**Before:** 20261217162721 (PR #13561) registers the Horse option holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer. Its name, cut to 60 characters, is the name 20261214041555 is recorded under. After PR #13635 the installer correctly sent it, and the applier's database claim (smarter_private.fn_ca_migration_applier_claim_admit) refused it at 22:15 CST with ERROR 55000 migration_already_applied, because that claim matches any recorded name. The option has no whitelist row in production, the Backup Engine keeps deferring every candidate that carries the file, and no engine release can be certified.

**After:** the same single register call is issued as 20261218041830_horse_option_register_opener_reraise_priced_on_every_answer.sql, and 20261217162721 is marked SUPERSEDED BY 20261218041830, so every installer, the Backup selector and the liveness checks skip it. Register migrations are idempotent and commute, so the tree's whitelist is unchanged (gen-horse-option-switch-sql.ts --check: 521 options).

**Guard:** tests/a-shared-name-is-not-another-files-install.law.test.ts now fails when any group of migrations from the order floor on that shares a 55-character name holds more than one file that is not superseded. scripts/new-migration.mjs already refuses to reserve such a name (#13635).
