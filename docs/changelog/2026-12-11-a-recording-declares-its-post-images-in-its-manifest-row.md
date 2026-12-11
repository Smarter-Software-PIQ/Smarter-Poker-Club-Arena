# A recording declares its post-images in its manifest row (2026-12-11)

## What was wrong

Two laws could not be passed by a migration that records SQL production has
already run:

1. `tests/a-patched-function-declares-its-post-image.law.test.ts` requires
   every function a migration pins by pre-image md5 to have its post-image
   declared in the same file. A verified recording is byte-identical to what
   production ran (its md5 is pinned in
   `scripts/ci/recorded-migrations.manifest.json`), so it cannot gain a line.
   A recording that pins a function could never pass.
2. `server/src/config/theOwnerSheetOwnsItsRows.law.test.ts` looked for the
   newest migration containing both the catalog `CREATE` and the text
   `$catalog$`, and parsed what followed as the sheet document. A migration
   that rebuilds the catalog from the installed one inside a `DO $catalog$`
   block matched, and its SQL was parsed as JSON and threw.

Three migrations installed in production on 2026-12-10 (20261210160620,
20261210163403, 20261210164850) are in exactly this position. Their pull
requests could not go green, so their files never reached main, and
`Installed and merged migrations agree` has been red on every pull request and
every push to main since about 10:03 AM Chicago on 2026-12-11.

## Fix

1. A verified recording declares what it left installed in its manifest row:
   `postImages`, a list of `{ "function": "schema.fn(args)", "md5": "<md5>" }`.
   `scripts/ci/check-migration-preimage-collisions.mjs` reads it
   (`recordedPostImages`) and so does the law. Only the classifier's exact
   "recorded" answer admits a row: new work, an edited recording, a malformed
   entry or an unreadable manifest get nothing, and the in-file rule binds as
   before. A recording that pins a function and declares nothing still fails.
2. The owner-sheet law reads the newest migration that actually carries the
   sheet document. A `$catalog$` projection is judged as a projection: it must
   start from the installed catalog and must not write inside an event config.

This change holds no migration and no manifest row. The three recordings stay
with their own pull requests.

## Proof

- Post-image law: 6 tests (3 new on throwaway repositories: a declared
  recording passes; a silent, mis-declared or malformed one fails; new work
  and a forged row get nothing; the checker reports a later pin of the old
  body as a collision and accepts a pin of the recorded body).
- Owner-sheet law: 20 tests (2 new).
- `check-migration-preimage-collisions.mjs`: OK over 524 checked migrations.
