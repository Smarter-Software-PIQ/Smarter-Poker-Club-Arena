---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/a-measured-number-typed-into-source-is-on-record.law.test.ts,
    tests/a-refuted-table-names-every-reader.law.test.ts,
    tests/an-option-on-a-table-refuted-against-people-does-not-act.law.test.ts,
    server/src/engine/aFittedShadeDeclaresWhatItPools.law.test.ts,
  ]
---

### Numbers In Source Said How People Play And Nobody Had Asked People

- Symptom: seven numbers that Horse decisions read do not describe people. Three were counted on Horses and people together: `RERAISED_POT_PRIOR` (a PLO 3-bettor folds to a 4-bet 0.384 of the time; people did so once in 1,242 answers), `OMAHA_EV_FOLD_MODEL` (folds over break-even 1.289 and 1.458; people heads-up 0.99 and 1.00) and `OMAHA_STRONG_HAND_CHECK_FOLD_POPULATION` (fold to a big river bet 0.82; people 0.63). Four were stated with no measurement: `OMAHA_EV_BEHIND_SHARE` (0.25; people in PLO4 0.41), `OMAHA_EV_CALLER_SHARE` on the river (the top 0.35 of holdings; people's shown calls 0.58 and 0.64), `OVERCALL_SHARE` (0.5; people 1.17) and `OVER_THREE_BET_JAM_WIDTH_DEEP` (0.035; people 0.10).
- Why and how it got there: each number was typed when its option was built, from the hands at hand (mostly Horses, who play most hands) or from judgement, and the comment beside it was the only record. The laws on fitted tables did not read numbers in source until 2026-12-25, and the first records said `untested` and `assumed`: true, and no option was held by them.
- Fix: each number was tested on people with the definition written and hashed first (lane record `pooled42/DEFS-D.md` and `DEFS-D2.md`), and its record now says `refuted` in `docs/horse-inline-measured-numbers.d` and in `docs/horse-fitted-shades.json`, with the people and Horse figures, the direction of the error and every module that reads it. The switch tool refuses to switch on the off options that would bring one into a decision, `omahaReraisedPotCallIsPriced` first. A stated number is judged on people alone and is called stated, not pooled.
- What it does to options that are on: nothing. An option that already read a number when it was refuted, or that prices PLO6 (not tested), is named under `readButNotHeld` with its reason; the tool prints nothing about it, does not keep it from going off or back on, and no live number was edited. The replays that say what each number does to live play are in the reasons.
- Guard: the inline law wants a refuted number to say so in both records, an assumed one included. Clause F of the pooling law wants a stated number to be refuted by at least 40 answers of people, 3 standard errors away, and holds the list of options that read one without being held, so no new option can join it. The readers law wants every module named. The switch law wants the off options refused and no word on the ones that are on.
- Gap (open): no number is replaced. Where a build with people's figures exists it was graded without a gain (`omahaEvFoldModelHeadsUp`, `omahaMultiwayFieldIsPeopleMeasured`). The turn width of a caller, the PLO6 readings and the averages of `OPPONENT_EXPLOIT_ENVELOPE` (a Horse population by its own words) are not refutations here.
