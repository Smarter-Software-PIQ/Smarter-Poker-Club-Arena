# tests/a-superseded-failure-is-rechecked-at-the-live-release.law.test.ts

A test that fails in a post-deploy run whose release was superseded mid-run is re-run, by title, from the specs as written at the release production now serves (`scripts/ci/recheck-superseded-failures.mjs`). It is a non-verdict only if it passes there or no longer exists; if it fails again it is a defect and the run stays red. Found by Post-Deploy E2E run 48661334986 (2026-12-10), where a real settings defect was reported as a superseded non-verdict.
