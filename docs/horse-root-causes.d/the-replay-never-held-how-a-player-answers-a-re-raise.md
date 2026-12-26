---
group: Process Defects Found On The Way
options:
  [
    omahaPreflopReraiseDefencePricedInPosition,
    omahaPreflopJamFacingReraiseIsPriced,
    omahaReraisedCallVsRaisePriced,
    omahaOopReraiseRangeReadsOpenerRecord,
  ]
guards: [theReplayHoldsHowAPlayerAnswersAReRaise.law.test.ts]
---

### The replay never held how a player answers a re-raise (lane sweepC, 2026-12-25)

- Symptom: in a replay of 20,290 recorded PLO preflop decisions the option omahaOopReraiseRangeReadsOpenerRecord changed nothing beyond its parent, on none of them.
- Why and how: a live decision carries two records of each seated opponent from his stored public row, his answers to a raise of his own re-raise (since 2026-11-18) and to a 3-bet of his open (since 2026-11-24). The replay's rebuild of the platform rows (2026-12-24) covers the counters of the same row and not these two, and the view it composes for a decision copies the street read only. Every read of them came back empty, which the rules treat as an unknown player, so an option that prices a player's answer from his record was replayed on the starting guess for everyone. The self-check could not see it: it compares the live arm, and the options that read the records were off, except omahaPreflopReraiseDefencePricedInPosition, whose cells are a few decisions in a thousand.
- Fix: the platform rows now include both records (learnHistoryAnswerRecords: the store's own reducers and keys, hands settled before the decision only), the composed view carries them, and the output says so (meta.answerRecords).
- Guard: the law fails on the old replay (both records undefined) and pins the count, the as-of rule and the read path.
- Gap (open): the records are rebuilt from the retained history, one row per game, format and size, while the live row is per ante and speed domain. Checked against the stored rows of 2026-12-25 (PLO4 and PLO5 cash, players with two or more opportunities): his fold share to a raise of his re-raise is 0.003 stored and 0.004 rebuilt for people (15 and 13 rows), 0.461 and 0.436 for Horses; to a 3-bet 0.022 and 0.018 for people, 0.321 and 0.323 for Horses.
