# A rerun binds the spectator evidence of its own run

2026-12-13

The 16:00 Chicago release sealed in receiver run 49166500927, attempt 1. GitHub then refused to start three of
its follow-up jobs ("The job was not started because your account is locked due to a billing issue"), so the
spectator binding and the cutover-log post never ran. Once the lock cleared, re-running the failed jobs ran the
binding as attempt 3, while the sealed receipt and the spectator's witness, outputs of attempt 1 jobs that were not
re-run, said `49166500927-1`. The binding asserted the evidence runId equals the current attempt, failed, the
log post was skipped, and no rerun could ever have succeeded.

`scripts/ci/correlate-cutover-spectator.mjs` now binds the evidence at the attempt that wrote it when that attempt
is of this run and no later than the current one (`evidenceRunId`). Every other check is unchanged: the receipt
and the witness must still name the same attempt, and evidence from another run or a later attempt is still
refused. Pinned in `tests/cutover-spectator.law.test.ts`.
