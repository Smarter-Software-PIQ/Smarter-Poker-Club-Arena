# tests/a-job-log-is-read-one-way.law.test.ts

A script reads a GitHub job log through `scripts/ci/lib/gh-text.mjs` (or a request that is not made by `gh`). The hosted runner's `gh` refuses a body with terminal colour codes unless it is given `--allow-escape-sequences`; the Mac's older `gh` does not know that flag. Asked the plain way, a script works where it is written and cannot tell where it runs. The law stands in for both ages of `gh` and refuses any script that asks the plain way.
