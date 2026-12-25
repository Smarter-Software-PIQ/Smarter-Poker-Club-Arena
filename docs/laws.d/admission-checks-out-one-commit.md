# tests/admission-checks-out-one-commit.law.test.ts

The `admit` job of `publish-club-arena-client.yml` checks out one commit of the selected target (`fetch-depth: 1`) and runs no fetch of its own; `scripts/ci/publisher-client-singleflight.mjs` completes the target's own ancestry (`targetAncestry`) before each of the proof's Git reads, which happen only when both origins already serve that exact target, and a fetch that fails means "not published".
