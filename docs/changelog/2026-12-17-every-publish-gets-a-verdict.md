# Every Published Client Gets A Complete Verdict

## What Broke

On 2026-12-17 three Post-Deploy E2E runs concluded `cancelled`: 50031732410 (a stood-down run marking itself
superseded, correct), and 50031213162 and 50044557336, whose `Client browser verification` jobs had no runner and no
steps. They had queued behind run 50031564626 (3 h 7 min, 88 minutes of it in "Run the specs that need a deployed
page") for up to 82 minutes and were replaced by newer runs entering the same concurrency group.

## Cause

The client lane's job-level concurrency group keeps `cancel-in-progress: false`, so GitHub keeps one running and ONE
pending job and replaces the pending one (deliberate and pinned by `tests/unit/postDeployE2EConcurrency.test.ts`: the
running certificate is never killed, and the job that runs re-targets onto what production serves). Two readers then
treated the replacement as harmless without checking it: `record-post-deploy-verdict.mjs` files a replaced lane as "the
run that replaced it carries the verdict", and `check-main-is-green.mjs` steps over cancelled runs. Nothing confirmed
that a later complete verdict really covered the replaced publish; a chain of replacements, or a replacing run that
never reached a verdict, would have left a published client unverified with every signal quiet.

## Change

- `scripts/ci/every-publish-gets-a-verdict.mjs`: for every Publish Club Arena run in the last 30 hours whose
  `publish-to-origin` job landed, it names the first complete client verdict (the lane read production and ended
  success or failure) that started reading production after the publish landed. The publisher only moves production
  forward, so that verdict tested the publish or a descendant: the publish's own run, or the newer run that superseded
  it. A publish with no covering verdict after 6 hours is overdue (exit 1); an unreadable answer is exit 3, never 0.
- `production-integrity-audit.yml` job `every_publish_has_a_verdict` runs it hourly and writes the table to the run
  summary. A red job there is read by `check-main-is-green` and raised as its durable issue.
- The concurrency setting is unchanged on purpose: cancelling the running certificate instead would kill verdicts.

## Measured

`node scripts/ci/every-publish-gets-a-verdict.mjs Smarter-Software-PIQ/Smarter-Poker-Club-Arena 30 6` on 2026-12-17
15:5x UTC: 27 publishes, 26 covered (every covering verdict on these two days was `failure`; those failures are other
lanes' defects), 1 pending (published minutes earlier), exit 0. Publish 61f63587db (the one run 50044557336 was queued
for) is covered by run 50031564626.

## Not Done Here

Sharding the client browser job across parallel runners. The 88-minute step is one sequential script of about thirty
suites with a Phase 1 release bracket, per-suite report files read by later steps of the same job (`release_window`,
`phase1_verdict`, the hero and Phase 1 coverage checks) and one provisioned production account cleaned up at the end.
Splitting it needs per-shard accounts, an artifact hand-off and an aggregate verdict job, and is a separate change.

## Hardening

`tests/every-publish-gets-a-verdict.law.test.ts`: what counts as a landed publish and a complete verdict (the replaced
shape is not one), covered by its own or a superseding run, pending inside the grace, overdue after it, unreadable input
throws, and the audit job runs it with no swallowed exit.
