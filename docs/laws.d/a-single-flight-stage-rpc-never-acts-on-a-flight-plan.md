# tests/a-single-flight-stage-rpc-never-acts-on-a-flight-plan.law.test.ts

The single-flight stage RPCs (whole-roster day end, bag, reschedule and resume) abort on a multi-flight plan because its receipts are admitted only under the flight RPCs' marker (20261217165525), and a flight plan is sealed only by its own capability-gated seal (executed by scripts/ci/test-multi-flight-stages.py).
