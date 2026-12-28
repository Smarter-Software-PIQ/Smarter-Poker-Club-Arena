---
group: Process Defects Found On The Way
options: [opponentRecordIsOnePerPlayer]
kind: process
guards:
  [
    server/src/engine/horseDecision/theFirstDecisionKnowledgeCounter.law.test.ts,
    tests/unit/theFirstDecisionKnowledgeRead.test.ts,
    tests/a-new-opponent-read-goes-through-the-shared-read.law.test.ts,
  ]
---

### Nothing measured what a Horse knew at its first decision against a player (found and hardened 2026-12-27 by the shared memory swarm, worker shm-verify)

- Symptom: the owner, Dec 27: "YOU KEEP SAYING ITS FIXED BUT IT NEVER IS". One player (1,532 hands, 107 heads-up matches against Horses) met a Horse that held 0 or 1 of his hands at the first decision of 102 matches; match 60 was played like match 1.
- How it was measured: every stored decision record of Dec 27, 12:30 AM to 4:00 PM Central, all games (`or`, the deciding Horse's own count of each live opponent; `kh`, the platform's lifetime public hands of him), reduced to the FIRST decision of each Horse against each opponent in each session (tournament or cash table). 82,218 first decisions (862 Horses, 888 opponents, 209 sessions). The platform held 20 or more hands at 81,819. The Horse held 0 at 44,976 (55.0%), under 5 at 95.9%, 20 or more at 0.4%, half of the platform's count at 3, 95% of it at 0. Largest count held: 123, against a median platform count of 27,420. No game or format was better than 36% blind. A count fell inside a session 135,819 times.
- Cause (of the process defect; the memory faults themselves are the swarm's other write-ups): every existing read of the memory averaged over ALL decisions. The continuity read counts falls; the by-game read counts decisions where the Horse held nothing of EVERY live opponent (0.4% to 5.8%), which a long session dilutes: a Horse that is blind for its first decisions against each new player and holds 40 hands an hour later reads as healthy. No read compared the Horse's count with the platform's at the moment the two first met, and no counter or alert existed for it. Each fix (one view per Horse, the same style evidence on every worker, the entry reads) was graded on its own bars, none of which is this number, and each PASS was reported as memory fixed.
- When it was introduced: with the first memory read (2026-12-22); the fields needed (`or` since Dec 18, `kh` since Dec 22) were stored and never read together.
- Fix shipped here (no Horse decision changes): the read `scripts/ops/horse-first-decision-knowledge.mjs` (by game and format: blind share, whole-record share, falls inside a session, worst cases; ACT while blind is over 0.5% or whole under 99%); the live counter `poker_horse_first_decision_knowledge_total` (engine main thread, after the decision's record is noted) and the alert `HorseFirstDecisionBlindToAKnownPlayer`, silent until the switch-on pull request sets `SHARED_MEMORY_EXPECTED_LIVE`; the inventory law on direct opponent reads and hand floors.
- HARDENING: (1) "fixed" is said of the shared memory only on this read's PASS on real hands (the swarm's acceptance declaration, hashed before its window). (2) Once expected live, a blind share over 5% in any game and format alerts within the hour, including when the carry is switched off. (3) A new decision path that reads an opponent straight from the Horse's own memory, or a new hand floor on a read, fails the law until it goes through the shared read or records its reason.
- Gaps (open): the counter keys a first decision by table, not by tournament (a table move counts again: intended for the alert, more first decisions than the read's); the read orders decisions by their hand's time (two overlapping Lightning hands can swap); `kh` is absent when the platform's profile is not warm in the engine (0.1% of first decisions on Dec 27), and those are reported as unmeasured, not as known.
