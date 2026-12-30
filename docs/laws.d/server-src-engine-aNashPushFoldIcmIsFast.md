# server/src/engine/aNashPushFoldIcmIsFast.law.test.ts

The pay-jump read of `nashPushFoldIcm` costs at most 1.1x the option-off decision where it runs (telemetry off), and under 3x in total with telemetry armed, when the decision is made once more for its per-hand receipt. Root cause: docs/horse-root-causes.d/an-option-that-could-never-be-switched-never-named-the-hands-it-changes.md.
