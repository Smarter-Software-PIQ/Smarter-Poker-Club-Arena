# A draft is tested once, when it is ready

Lane: ci-and-agent-tooling. Incident: ci-tests-unfinished-work.

## What Was Slow Or Wrong

Every push to an open pull request started the complete run, 188 machine minutes on average, whether or not the
author was about to push again. Of the last 300 finished runs (December 30), 20 were replaced by a newer push while
they were running: 5,195 of 56,472 machine minutes, 9.2 percent. A draft pull request was tested exactly like a
finished one, so there was no way to say "not yet", and none of the last 300 pull requests was an open draft.

## Why It Broke

`ci.yml` never read whether a pull request was a draft, and never listened for `ready_for_review`. Holding work back
on a draft without care would have been worse than the waste. GitHub counts a skipped required check as passed, and
it reads a commit's last result for a check until a newer one exists. Between "ready" and the new results, the draft
run's checks are the ones that decide a merge.

## What Changed

- `changes` answers `draft`: true only when the event and the live pull request both say so. A run that began as a
  draft and finds the pull request ready tests everything, so the order of two events cannot strand a commit.
- Fourteen heavy jobs stay out of a draft run. Classification, compilation, repository checks, the credential scan,
  the native fixture and the three small money proofs still run.
- `ready_for_review` starts the complete run, in the same concurrency group, after the draft run has ended.
- The required checks needed no new rule. Each already refuses a suite that was due and did not run, so on a draft it
  is red. They now also say "DRAFT: NOT TESTED YET" and how to end it.
- `scripts/agent-push.sh` prints the draft route after every push, and `PUBLISHING.md` describes it.
- The search for a check that blocks every branch ignores drafts: they are all red at the same steps.

Drafts are a choice. `Agent Open PR` still opens an ordinary pull request, because nobody is waiting to mark its pull
requests ready and a draft there would leave finished work stuck.

## What Stops It Coming Back

`tests/a-draft-is-tested-when-it-is-ready.law.test.ts` evaluates every job condition and runs every gate script as
written, over ten kinds of change. A required check that a draft held anything back from must be red; a job held back
with no required check to notice fails the law; a required job that does its own work may never be held back.
