# tests/every-alert-has-one-owning-lane.law.test.ts

Every alert has exactly one owning lane: every Reliability Controller incident class that a migration writes, and every class an alert the repo emits resolves to, names exactly one lane that ops/ownership.json defines in alertOwners.byIncidentClass, with no class listed twice, no list value and no misspelled class (on 2026-12-16 #13500 and #13507 built the same hand-gap fix because no alert named an owner).
