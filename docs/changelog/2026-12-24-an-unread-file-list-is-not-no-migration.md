# An unread file list is not "no migration"

Law: `tests/an-unread-file-list-is-not-no-migration.law.test.ts`. Found while checking whether any required check could not fail.

**What was wrong.** `Window migrations install against production's schema`, `Production's DDL guards pass before merge` and `Ordinary migrations apply, probe and prove on production's schema` trust one list of changed migrations. It was read with `gh api ... | grep ... > changed.txt || true`, so a GitHub refusal gave an empty list and all three passed without a rehearsal. If that job failed or never ran, the three were skipped, and a skipped required check counts as satisfied.

**What it did.** No pull request is known to have merged through it. The newest 60 failed runs hold one failed list, a hand-started draft on December 18, and all three checks were skipped there.

**Now.** The list is read on its own line, so a refusal fails the job, and an answer with no file at all is refused. The three checks always run, and their first step is red unless the list was read. A pull request from a fork is therefore red here too; its migrations were never rehearsed.

The other required checks were read for the same fault. None has `continue-on-error`. Four steps inside them do, and each only writes a summary or a warning: commit message lint, dependency audit, image budget and build inventory.
