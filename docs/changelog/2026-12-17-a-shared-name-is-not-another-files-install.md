# A Name Shared With Another File Is Not An Install

**What broke.** `scripts/new-migration.mjs` cuts a migration's name to 60 characters. On December 17 the file
`20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql` (PR #13561) came out with the same name as
`20261214041555` (PR #13391). When its install ran, the applier found the December 14 row by name and answered
ALREADY-APPLIED, so the December 17 file never ran. The Backup engine counts installs by version, so it kept seeing an
uninstalled file on main and would not certify any release. The 7:00 PM CST engine cutover shipped nothing.

**Why.** Every installer path accepted a row with the same name as proof, even when that row's version belonged to a
different committed file.

**The fix.** One rule in `scripts/ci/recorded-as-this-file.mjs`: a row records this file when it carries this file's
version, or when its name matches and its version is not the version of another committed file. A name recorded under a
version no file carries is still the apply-time stamp the name fallback was built for. The applier, the queue's
already-applied check, older-first, the newer drain, the window installer, both door checks and the liveness check all use
it. `scripts/new-migration.mjs` now refuses a new name that matches an existing file's name in its first 55 characters.

**What stops it coming back.** `tests/a-shared-name-is-not-another-files-install.law.test.ts` replays the December 17 pair
through every path, keeps the apply-time stamp and the superseded twin `20261118025205` working, and the queue step's own
script is run against a stand-in database with the shared-name row.
