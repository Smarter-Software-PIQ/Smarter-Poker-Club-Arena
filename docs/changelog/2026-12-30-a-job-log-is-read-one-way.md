# 2026-12-30: A Job Log Is Read One Way

Lane: ci-and-agent-tooling. Incident: a-log-reader-blind-on-the-hosted-runner.

## What Was Slow Or Wrong

The pipeline watch went live at 7:05 PM Chicago. Its slow-publication alert worked, raising and then resolving a real alert. Its other three answers said "could not tell" on every run that had a failure to read.

## Why It Broke

A job log carries colour codes. The hosted runner's `gh` refuses to print them without a flag that the Mac's and the cloud workspace's older `gh` do not know, so the script passed every trial and was blind on the runner. The same trap was mended in the readiness check and in the migration alert in November, in each script by itself, so the next script met it again. Four other scripts had it too: the client and engine timing readers, the random-failure list and the new stale-time report.

## What Changed

`scripts/ci/lib/gh-text.mjs` is the one reader. All six scripts use it, the migration alert included, whose own copy is gone.

## What Stops It Coming Back

`tests/a-job-log-is-read-one-way.law.test.ts` runs the reader and the watch against both kinds of `gh`, and refuses any script that reads a log the plain way.

## One Run That Could Not Be Listed Lost The Rest

Once logs could be read, the list of tests that fail by chance still could not tell: GitHub answers 502 when it is asked for the jobs of some runs that are still being tried again, and one such run threw away the answer of all the others. Only finished runs are asked about now, one unread run is named and asked again an hour later, and what was read is recorded first. More than a quarter unread is still "could not tell".
