---
group: Process Defects
options: [ownPublicHistoryIsAsOfItsRead]
guards:
  [
    server/src/services/aCacheInFrontOfAHorseDecisionInputCarriesItsReadInstant.law.test.ts,
    server/src/engine/horseDecision/ownPublicHistoryAcrossARestart.law.test.ts,
  ]
---

### ownPublicHistoryIsAsOfItsRead (PLO lead-21 determ21, 2026-12-17): a performance cache changed a Horse decision input with no switch and passed the flag-off check

- Symptom: Wave 7B (#13477, live Dec 16 7:05 PM) put a 15-minute process-wide cache in front of every Horse's own public-history read. A new worker memory for the same Horse could hydrate from a window read up to 15 minutes earlier, missing every hand the Horse played since, and the packet was stamped with the delivery time, so the decision record claimed a freshness it did not have. Modelled on Dec 17 hands: 17.8% of hydrations (4 workers), age p50 455 s, each missing own hands (p50 3, p90 12, max 34).
- Why it could happen with no switch: the change was a database-load fix in a service file, and the Horse option rules apply to code that changes a decision rule; nothing classed a cache in front of a decision input as a decision change. Why the flag-off check passed: it replays recorded decisions with opponent memory off, in one process, and never restarts a worker or hydrates a new memory, so the only path the cache changed was never exercised. The cache's monotonicity check (`fetchedAtMs <= cutoffMs`) stopped future hands leaking but nothing checked that a window was still complete.
- Fix: the cache entry carries its read instant to the consumer and every serve is counted by source and age (live, decision-neutral); behind the new default-OFF option, a window the observer has played past (a committed own hand under the same read key) is never served and the packet carries the read instant.
- Guard: `server/src/services/aCacheInFrontOfAHorseDecisionInputCarriesItsReadInstant.law.test.ts` (read instant reaches the consumer; every decision-input cache enumerated with how its read time travels: own history, per-worker history cache, tournament brain context, pooled public bootstrap, opponent HUD store; an unenumerated TTL cache in a Horse decision service fails); `server/src/engine/horseDecision/ownPublicHistoryAcrossARestart.law.test.ts` (a cold worker with opponent memory on decides the same from a cache hit and a fresh read).
