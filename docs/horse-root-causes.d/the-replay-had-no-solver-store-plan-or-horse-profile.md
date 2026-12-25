---
group: Process Defects Found On The Way
options:
  [
    holdemRiverBluffIsPricedOnPeople,
    holdemTurnBluffIsPricedOnPeople,
    omahaRiverBluffIsPricedOnPeopleFolds,
    omahaRiverBluffIsPricedOnBlockers,
    omahaRiverBetPriorReadsHisFrequency,
    v29GtoFlop,
    v30GtoTurnRiver,
  ]
kind: process
guards:
  [
    server/src/benchmark/ReplayLiveDecisionInputs.law.test.ts,
    tests/unit/theGuardReplayNeverPrintsAZeroItCannotReproduce.test.ts,
  ]
---

### With nothing to call, the replay lacked the solver store, the Horses' own profiles and the plan between streets (found and fixed 2026-12-22 by PLO lead-24 worker checkgap24)

- Symptom: after the flop, with nothing to call, live Horses did not do what the replay of the same code did, while decisions facing a bet reproduced. Good hands in heads-up No Limit cash were bet 57% of the time live and 77% in the replay on the flop, 37% and 58% on the turn (Dec 14 to 21). So no bluff or value-bet option could be judged.
- Which side is right: live. The replay left out what the worker holds.
- Why and how: the worker loads its stores before it takes a decision (`workerRuntime.startOwnedServices`), and the replay is a second, hand-made list of the same inputs. Nothing compared the two lists, and an empty store is silent: the code reads it as "no advice" and goes on. Four inputs were missing:
  1. The solver open-node store (`gto_postflop_compact`, loaded by `loadGtoPostflopForBoot`). A heads-up Hold'em Horse with the betting lead and nothing to call draws his check, small bet or big bet from it (V29 flop, V30 turn and river: the `gtoStreetAdvice` call in `HorseLogic.decidePostflop`). Nothing facing a bet reads it, which is why only openings disagreed. This was the largest part.
  2. A Horse opponent's lifetime profile. The stored one holds every hand he played (median 23,909 hands in No Limit, 4,600 in PLO4); the replay built it from hands with a person in them only. The river bluffs priced on his folds were priced on almost nothing.
  3. The plan a Horse carries from street to street (barrel intent and its outlook). An earlier test of it here found nothing because the replayed hand had no identity, so the plan was never stored.
  4. The phase 10 to 13 packs, which a live cash decision runs as `candidate` by the owner's order of 2026-10-26; the replay left them in shadow. Small.
- Measured on every cash decision with nothing to call and a person dealt in, Dec 14 to 21 (excess disagreement: the replay's seed-to-seed agreement minus its agreement with live; 0 is perfect):

| Game and street | Decisions | Before         | After         | Live bets | Replay bets before | After |
| --------------- | --------- | -------------- | ------------- | --------- | ------------------ | ----- |
| NLH flop        | 2,669     | +4.9% +/- 0.5  | +0.9% +/- 0.3 | 37.0%     | 40.7%              | 36.2% |
| NLH turn        | 1,689     | +4.8% +/- 0.6  | +1.1% +/- 0.4 | 45.5%     | 48.3%              | 44.5% |
| NLH river       | 978       | +10.1% +/- 1.0 | +3.4% +/- 0.7 | 49.2%     | 48.6%              | 48.9% |
| PLO flop        | 2,364     | +2.3% +/- 0.4  | +2.3% +/- 0.4 | 37.3%     | 38.0%              | 38.0% |
| PLO turn        | 1,439     | +4.8% +/- 0.6  | +3.7% +/- 0.6 | 49.2%     | 51.2%              | 49.4% |
| PLO river       | 866       | +4.1% +/- 0.7  | +2.4% +/- 0.6 | 42.6%     | 39.3%              | 41.6% |

- Fix: `ReplayLiveDecisionInputs.ts`. Both replay entry points load the store through the live loader's own function and refuse a memory-on Hold'em job without it (`--no-solver-store` says so by name); the guard pulls the store and the stored profiles of the Horses in the job (step 3d); plans are carried from the decision that chose the recorded action; the phase modes come from the worker's own admissions. The guard does not judge a Hold'em replay that names no store.
- Guard: the law replays 60 recorded live decisions the store decided and fails when they stop reproducing; it fails when the worker's boot waits for a load that is not placed in the replay or on the closed list of gaps.
- What the store costs or earns (for the lead, not a verdict): the store's mix is a draw, so its bets and checks are a natural experiment. 377 store-decided heads-up decisions against a person, Dec 14 to 21 (34 people in the 277 with a real draw): bet minus check +0.29 +/- 0.20 pots, and the hands' own heuristics instead of the store +0.34 +/- 0.15 pots a decision. It rests on eight days and a few big pots: not proven. The store is a mean over a class of boards and does not see what the hand made on this one (V58 takes only the strongest made hands out of it).
- Gap (open): what is left sits in the opponent's record. PLO flop and turn: the live record's EV of checking equals the replay's within its own draws, so cards, board, pot, stacks and sampling all reproduce; the EV of betting, which reads his folds, does not always. Where the replay holds the same number of hands on him as live did, the turn reproduces (PLO +0.7% +/- 0.9, n 248; NLH -0.3% +/- 0.7, n 521). The Horse-only hands a worker learns from are not in the pull.
- Gap (open): river openings still read +3.4% (NLH) and +2.4% (PLO). Most of the NLH ones are river bluffs near the edge of the people-priced option, which reads the fold record above. The guard's self-check still decides each time whether a river option can be judged.
- Closed 2026-12-22 (second pass): the push/fold charts (`memory_charts_gold`, V27) were missing too. They answer only where the pot has no ante: a Hold'em stack of 15 bb or less folded to, and a big blind facing a lone small-blind all-in of 25 bb or less. With an ante the computed table answers and no chart is read. Every Horse tournament decision of that kind Dec 18 to 21 whose cards were kept (9,968 decisions, 2,727 that a chart answered) was replayed with and without them: 682 took another action, none of them a decision no chart answers. With the charts the replay took the live action 99% to 100% of the time.

| No-ante tournament decision    | Answered by a chart | Another action without them | Live action, with | Without |
| ------------------------------ | ------------------- | --------------------------- | ----------------- | ------- |
| First in, 6 bb or less         | 501                 | 206                         | 99%               | 59%     |
| First in, 6 to 10 bb           | 470                 | 146                         | 99%               | 68%     |
| First in, 10 to 15 bb          | 1,302               | 268                         | 99%               | 80%     |
| Big blind v small-blind all-in | 304                 | 29                          | 100%              | 90%     |
| All-In-Or-Fold tables          | 150                 | 33                          | 100%              | 78%     |

The first-in and big-blind rows are ordinary tables. The Horses made 1,756,899 No Limit tournament decisions before the flop in those four days, so a grade that is not about short stacks at a table with no ante is not moved by this. Both entry points now refuse a memory-on Hold'em job without the charts (`--no-push-fold-charts` says so by name), the guard pulls them, and the law replays 80 recorded decisions.

- Gap (open): a stored Horse profile is as of the pull, not of the decision.
