# server/src/services/aFullHandLaneIsWaitedFor.law.test.ts

A tournament hand call that meets a full direct database lane waits up to 50 ms for the next free connection instead of being sent to the slower shared road at once; the line is bounded, and a call that gives up was never sent.
