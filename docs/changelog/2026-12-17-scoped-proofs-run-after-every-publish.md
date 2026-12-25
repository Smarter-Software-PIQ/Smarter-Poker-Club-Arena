# The Scoped Proofs Run After Every Client Publish

## What Broke

On the night of 2026-12-16/17 the scoped proofs (Scoped Cashier UI Proof, `verify-cashier-ui`, and the published hero
celebration proof, `run-hero-celebration-proof` in `post-deploy-e2e.yml`) each finished in minutes when a person
dispatched them, while the full Post-Deploy E2E suite queued for hours behind its production lock (run 50031564626
took 3 h 7 min) and newer publishes replaced three of its queued client jobs.

## Cause

Nothing started the scoped proofs after a publish. They were only ever dispatched by hand.

## Change

- `.github/workflows/scoped-proofs-after-publish.yml`: listens to `Publish Club Arena` completed on protected main (exact
  path, repository, branch and event bound, the head SHA proved on main). Job `decide` (no secrets) reads the
  publisher's jobs and both public `build-info.json` endpoints; job `send` (environment `github-app-main`) mints the
  estate App token and POSTs each scoped proof once.
- `scripts/ci/scoped-proofs-after-publish.mjs`: `decide` dispatches only when the publisher's one `publish-to-origin` job
  ran and succeeded and both endpoints serve that SHA; a newer serving SHA, or a run that reached no origin, is a named
  stand-down in the run summary; unreadable input throws. `proofDispatches` returns the two exact bodies the receivers
  admit (`client_sha` for the hero proof, an empty payload for the cashier proof).
- Sent as the estate App, never the job token. No receiver changed: both refuse the job token
  (`aJobTokenCannotStartTrustedWork.law.test.ts`), and an App dispatch with no intent nonce is admitted exactly as a
  person's dispatch, with the Prove step unchanged.

## Readers

A refused POST fails this run on main; a failing proof fails its own Post-Deploy E2E or Scoped Cashier UI Proof run on
main. `check-main-is-green` in `production-integrity-audit.yml` reads both.

## Hardening

`tests/scoped-proofs-run-after-every-publish.law.test.ts`: the listener binding, every `decide` outcome (including
unreadable input throwing), the two exact bodies (the cashier receiver's `admitDispatch` accepts its payload), one POST
per body with no retry or wait loop, the App token only, and the receivers' unchanged admission.
