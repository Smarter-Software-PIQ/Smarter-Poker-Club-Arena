# Every Alert Has One Owning Lane

Date: 2026-12-17 (Chicago). Lane: ci-and-agent-tooling.

## What Broke

On December 16, two agent chats built the same fix for the hand-gap alert
("Unintended Delay Between Hands", raised by `fn_ca_hand_gap_watch`). Pull
request #13500 merged and #13507 was thrown away. #13507 declared
`Lane: club-arena-engine`, a lane `ops/ownership.json` does not define, and
the Ownership map check only warned about it.

## Why

Nothing in the repo said which lane owns an alert:

- Every operational alert reaches the whole agent fleet through one shared
  target task (`docs/runbooks/operational-alert-intake.md`), with no lane.
- `infra/monitoring/alert-owners.json` names an owning repository, source
  paths and a verification command for each Prometheus alert, never a lane,
  and it covers only Prometheus alerts.
- `ops/ownership.json` owns paths and database functions, not alerts.
- `docs/reliability-controller/alert-producer-resolution.json` names
  producers, not owners.

So any chat that saw an alert could take it, and two did.

## The Fix

Every alert already has exactly one Reliability Controller incident class:
`reliability_classify` picks the first matching row of
`smarter_private.reliability_alert_classes` by priority then id, and the
incident row carries it. `ops/ownership.json` now has
`alertOwners.byIncidentClass`, which names exactly one lane for each of the
21 classes. So every alert has exactly one owning lane.

- `database` and `host_capacity` had no lane that covers them, so a new lane
  `database-and-hosts` owns them (its source is
  `docs/reliability-controller/CLASS-CATALOG.md`).
- `unclassified` belongs to `reliability-controller`, so an alert nobody has
  classified yet still has an owner: the lane that classifies it.
- The Ownership map check validates the map (each class names one known
  lane), reads `Alert: <alertname>` and `Incident class: <class>` lines from a
  pull request's description, warns when the declared lane is not the class's
  owner, and warns when another open pull request names the same alert. With
  these lines, #13507 would have been told on opening that #13500 was already
  fixing the alert and that `table-engine` owns it.
- `docs/runbooks/operational-alert-intake.md` says how to look the owner up.

Who gets paged and where alerts are delivered are unchanged. This is agent
routing only.

## How It Is Pinned

- `tests/every-alert-has-one-owning-lane.law.test.ts` fails when a class that
  any migration writes, or that any alert the repo emits (Prometheus rules,
  DailyDigest and CriticalPage rules, engine alerts, the Club Arena watches)
  resolves to, has no lane, names a list or an unknown lane, or is listed
  twice in the raw file; and when the map names a class no migration writes.
  Its RED case adds a new alert in a new class with no lane and shows it is
  caught.
- `scripts/ci/ownership-check.test.mjs` covers the map validation, the
  description lines, the duplicate-alert warning (the #13500 and #13507 case)
  and the wrong-owner warning.
- The classification replay moved unchanged into
  `tests/helpers/reliabilityAlertClassReplay.ts` so both laws read the same
  replay.

## Not Verified Yet

The duplicate-alert warning reads other open pull requests' descriptions
through the GitHub GraphQL API in CI; it runs for the first time on this pull
request's own check and on the next pull request that names an alert.
