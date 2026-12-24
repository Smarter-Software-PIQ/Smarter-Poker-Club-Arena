---
group: Opponent Records
kind: process
options: [holdemThinViewBandReadsThePlatformRecord]
guards:
  [
    server/src/engine/opponentKnowledge/aDecisionNeverReadsAThinnerRecordThanThePlatformHolds.law.test.ts,
    server/src/services/aDecisionRecordSaysWhatThePlatformHeld.law.test.ts,
    server/src/engine/opponentKnowledge/holdemThinViewBandReadsThePlatformRecord.law.test.ts,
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

### The first consumer (lead-25 worker memread28, 2026-12-24): the band read of a thin own view

- Symptom: two days after the shared read shipped, no rule read it (`consumers.d` held only its README). Owner, Dec 23: Horses must remember the players they meet. From Dec 20 8 PM to Dec 24 9 AM Central a deciding Horse held under 10 hands on a player the platform held 50+ hands on, in that game and format, on 26% to 29% of Hold'em cash reads, 64% to 70% of Hold'em tournament reads, 21% to 23% of PLO4 cash reads and 21% to 25% of PLO5 cash reads.
- Why the four memory options leave it open: one memory per Horse and opponent (`horseHoldsOneMemoryOfAnOpponent`) holds only hands that Horse was dealt in with him (still under 10 on 14% of Hold'em cash reads and 41% to 47% of tournament reads); the floor windows (`observerEntryReadsTheFloorRecordWindowed`, `preflopRaiseReadsTheFloorRecordWindowed`) replace a rate only after the own row has passed its own hand gate (`bandFor`: `s.hands >= 8`; `legacyExploit`: `s.hands < 10` returns neutral before the windowed fold rate is asked).
- Why the lifetime profile could not be the source as stored: it is kept per card family, so in Hold'em it mixes cash and tournaments; it has no PLO6 family; its packet reaches few decisions. The platform's shared rows are per game, format and table-size class, hold public counts only, are on every worker at every decision and cover PLO6.
- Tested before building (each player one cluster, one step ahead): the row of that game and format, shrunk at the declared strength, predicts the player's next VPIP, raise, fold facing aggression and bet when checked to better than the population rate in Hold'em cash (31 players, 2.1 to 3.1 SE), Hold'em tournaments (50 players, 1.5 to 2.8 SE) and PLO4 cash (7 players); not the fold to a street's first bet in Hold'em cash (-0.4 SE). PLO5 (1 player) and PLO6 (2 players) could not be judged.
- Fix: `holdemThinViewBandReadsThePlatformRecord` (default OFF): the Hold'em band read of an own row under 8 hands takes its two rates from the platform row through `decisionOpponentKnowledge`, which now accepts the row of this game and format in place of the family packet (`platform`, layer `row`).
- Not built, and why: Omaha (the Omaha branch of the same rule already reads the platform row first when `readScopedShrink` is on; without it the rule applies Hold'em thresholds); fold to aggression (the platform row stores the postflop fold to a bet, not the all-street statistic that gate reads); PLO6 lifetime profile and `kh` (a store change: a `plo6` family in `OpponentHudProfile.ts` `HUD_FAMILIES`, its table rows and backfill).
