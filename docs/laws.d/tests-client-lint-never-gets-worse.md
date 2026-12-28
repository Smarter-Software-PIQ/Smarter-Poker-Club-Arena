# tests/client-lint-never-gets-worse.law.test.ts

Until 2026-11-26 no CI job linted the client. The job added that day refused more than 1,084
warnings in all of `src`, so a change that merged past the number made it red for every later
change (#14778, a logo). Since 2026-12-27 `scripts/ci/client-lint-changed.mjs` runs inside the
required compile job and judges only the files a change touches: no error, and no more warnings than
the file had before.
