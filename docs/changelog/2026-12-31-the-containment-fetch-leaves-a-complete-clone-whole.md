# The containment fetch leaves a complete clone whole (2026-12-31)

`scripts/ci/record-engine-release-containment.mjs` still passed `--filter=blob:none` in a complete clone. That makes it a
partial clone: git writes `remote.origin.promisor` into the config every worktree shares, and old file contents are then
fetched one by one when a command needs them. The filter now goes only with the shallow cut, on a runner.

`tests/no-script-cuts-a-complete-clone.law.test.ts` checks that the setting stays unset.
