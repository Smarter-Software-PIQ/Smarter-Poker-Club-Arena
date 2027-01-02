# tests/a-test-nobody-runs-is-run.law.test.ts

A `*.test.mjs` file that no workflow, package script or other test runs is run by `scripts/ci/tests-nobody-runs.mjs`: on a pull request when the change can break it, on the daily run of main always. About twenty had been run by nobody, one of them broken (2027-01-02).
