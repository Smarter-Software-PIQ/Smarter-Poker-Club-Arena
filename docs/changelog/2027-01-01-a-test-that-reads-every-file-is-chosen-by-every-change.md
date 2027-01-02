# 2027-01-01: a test that reads every file is chosen by every change

**Seen.** #15645 merged green at 08:07Z and broke the file-URL law. Every client pull request after it was red, including the one repairing client publishing (alert 467097).

**Cause.** CI picks the tests a change can break by the files and folders each test names. A law that runs `git ls-files` with no folder, or only by an ending such as `*.ts`, names nothing, so no change chose it. Ten tests were missed this way, among them the live-credential and Sentry laws.

**Fix.** `affected-tests.mjs` now chooses those tests for every change. A pattern such as `src/*.ts` counts as listing `src`. A change that only these tests can see still runs everything, as before.

**Cost.** Ten or so more tests, 17 to 38 seconds of test time for a change.
