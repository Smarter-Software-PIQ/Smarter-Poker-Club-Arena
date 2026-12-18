# The Opener Re-Raise Migration Gets A Name Of Its Own

**What broke.** At 22:12 Chicago on December 17 the applier refused
`20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql`
with `migration_already_applied`: its 60-character name is the same as
`20261214041555`'s. #13635 taught the CI scripts that such a row is not this file's install,
but the database's own claim trigger (`fn_ca_migration_applier_claim_admit`) still refuses
any recorded name, whatever the version. Older-first then held every newer file behind it,
including Home Games `20261218015901` and `20261218020023`.

**The fix.** The file is renamed `20261217162721_horse_option_register_opener_reraise_priced_every_answer.sql`
(same version, same statement; the source name it passes to `fn_ca_horse_option_register`
follows the file). The trigger stays strict: a name recorded once is never sent again.

**What stops it coming back.** `tests/a-migration-name-is-unique-in-production-history.law.test.ts`
fails when any migration from `20261217162721` on shares its name, or its first 55
characters, with another committed migration.
