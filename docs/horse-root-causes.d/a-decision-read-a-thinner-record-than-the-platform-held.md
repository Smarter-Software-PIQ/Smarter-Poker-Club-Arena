---
group: Opponent Records
kind: process
options: []
guards:
  [
    server/src/engine/opponentKnowledge/aDecisionNeverReadsAThinnerRecordThanThePlatformHolds.law.test.ts,
    server/src/services/aDecisionRecordSaysWhatThePlatformHeld.law.test.ts,
  ]
---

### The shared opponent read (PLO/NLH lane adapt25, 2026-12-22): a decision read a thinner record than the platform held

- Symptom: on Dec 21 a deciding Horse held a median of 3 to 10 hands on a live opponent while the platform's lifetime profile of the same player held 100 to 36,000 (NLH tournament: 77% of decision-opponent pairs under 10 hands held with 100+ on the platform; NLH cash against a person 38%; PLO4 33%; PLO5 23%); PLO6 has no lifetime profile at all. Owner, Dec 22: Horses "NEED TO SELF ADJUST TO REAL TIME PLAY, THEY HAVE INFO TO ALL THE REAL TIME DATA AND PREVIOUS DATA".
- Why and how: five stores grew one fix at a time (the Horse's own view keyed by exact players dealt, the 30-hand window, the lifetime profile with its 7-day and session layers, the 24-hour floor window, the 72-hour bet memory) and each rule read whichever store existed when it was written, behind its own fixed hand-count step (8, 10, 12, 15, 20, 300). The lifetime profile is attached to PLO4/PLO5 cash decisions and 12% of NLH cash decisions and no production rule reads it. No record field said what the platform held, so the gap was invisible in every audit that read `or` alone.
- Measured (every hand with a person dealt in, Nov 22 to Dec 21, one step ahead): the six-chance read predicts the next action worse than the population rate for folds to a bet (-2.6% to -2.9%) and for every statistic between Horses (-2.3% to -4.3%); the full record with shrinkage n / (n + k) beats the thin read in every cell (+1.5% to +13%); PLO raise and re-raise rates move between sessions (7 to 8 points), where the last session predicts the next better than the lifetime.
- Fix (infrastructure, no decision change): one declared read (`server/src/engine/opponentKnowledge/OpponentKnowledge.ts`, `decisionOpponentKnowledge.ts`): session first, then recent, then lifetime, shrunk to the population by measured strengths, with its error; record field `kh` (what the platform held, by seat) beside `or`; each use written to the route trail as `src:kn:<stat>:<tier>`. Decision changes ship as default-OFF consumer options declared in `consumers.d`.
- Guard: the two laws above.
- Caught while building: the first draft read `vs.<street>.raise.sm` as his raise rate against small bets; that key counts how often his own small raise was strong when shown. The law now plays the hands and checks what each statistic counts.
- Known limits: kr is set equal to k2 (not fitted); between Horses the fitted k is larger than the table's; raise-against-a-small-bet reaches a decision only as the profile's blend, not raw lifetime counts; the lifetime profile mixes cash and tournaments in Hold'em and has no PLO6 family; the session layer exists for folds to a first wager only; the packet does not reach tournament, PLO6 and most NLH cash decisions. Each is a listed follow-up in docs/HORSE-SHARED-OPPONENT-READ.md.
