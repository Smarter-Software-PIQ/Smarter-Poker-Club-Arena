# What a Horse knew at its first decision against a player is measured, counted and alerted (2026-12-27)

Shared memory swarm (PLO lead-28), worker shm-verify. No Horse decision changes in this change.

## What was reported

The owner, Dec 27: the shared memory has been called fixed several times and never was.

## What was measured

Dec 27, 12:30 AM to 4:00 PM Central, every stored decision record: 82,218 first decisions of a Horse against an opponent in a session. The platform held 20 or more hands of that opponent at 81,819 of them; the Horse held none at 55.0%, fewer than 5 at 95.9%, and the platform's record at none. No existing read, counter or alert showed it: each averaged over all decisions.

## What changed

- `scripts/ops/horse-first-decision-knowledge.mjs`: the read, by game and format, from the stored records (read-only; rows keyed by a salted hash, no hand, seat or player id leaves the database).
- `server/src/engine/horseDecision/firstDecisionKnowledge.ts`: a record-only counter on the engine main thread, `poker_horse_first_decision_knowledge_total{variant, format, state}`, called after a decision's record is noted (tables and Lightning). Nothing reads it to decide.
- `infra/monitoring/alert-rules.yml`: `HorseFirstDecisionBlindToAKnownPlayer` (5% blind over an hour, 200 first decisions), silent until `SHARED_MEMORY_EXPECTED_LIVE` is turned true by the switch-on pull request. Runbook `docs/runbooks/horse-shared-memory.md`.
- `scripts/ci/opponent-read-inventory.mjs`, `docs/horse-opponent-read-inventory.json`, and the law `tests/a-new-opponent-read-goes-through-the-shared-read.law.test.ts`: 369 direct opponent reads in 30 files and 128 hand floors in 53 files are recorded; a new one fails until it goes through the shared read or records its reason.

## Proof

- The read reproduces an independent count of the same two hours (Dec 27 12:00 to 2:00 PM Central): 25,608 first decisions, 25,484 on known players, 52.7% blind, 34,521 falls, in both.
- Root cause: `docs/horse-root-causes.d/nothing-measured-what-a-horse-knew-at-its-first-decision.md`.
