# tests/phase14-reindex-workflow-and-cutover-runbook.law.test.ts

Guards the owner-dispatched zero-lock B-tree reindex workflow (.github/workflows/reindex-concurrently-bloat.yml), its strict allowlist and safety-gate runner (scripts/ci/reindex-concurrently-bloat-lib.mjs and scripts/ci/reindex-concurrently-bloat.mjs), and the 2XL/CCX33 cutover runbook (docs/ops/2XL-AND-CCX33-CUTOVER-RUNBOOK.md).
