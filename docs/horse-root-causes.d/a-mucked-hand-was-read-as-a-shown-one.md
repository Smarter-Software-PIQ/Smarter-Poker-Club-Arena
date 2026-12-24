---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    tests/a-persons-cards-are-read-only-when-shown.law.test.ts,
    tests/unit/horseShownHandsBiasAndValuationGate.test.ts,
    tests/unit/horseExploitAlarmPricesFolds.test.ts,
  ]
---

### A Mucked Hand Was Read As A Shown One, And A Fold Was Priced On Shown Hands

- Symptom: week audits and grade jobs took people's cards from `ca_hand_facts` where `went_to_showdown` was true. From Nov 1 to Dec 22 that flag covers 16,393 person rows; 1,509 of them (98 people, all cash: NLH 240, PLO4 304, PLO5 760, PLO6 197, hi-lo 8) were mucked and never seen at the table. Tournaments: 0 of 6,902.
- Why and how: `went_to_showdown` means "had not folded when two or more were left" (`handFacts.ts`), which is right for a statistic, and the row keeps the cards of everyone who put chips in. The engine tables every hand whose last river decision was a call (`HandController.applyShowdownRevealRules`), so a mucked hand since Nov 1 is a beaten hand that had not called the river: 1,501 checked it, 8 had no river action, none had called. Only `hand_history.showdown` says which hands were shown, and nothing made a reader ask it.
- What was affected: no table a live option prices on. The repository pulls behind them select shown cards only, and the 11 tables that reproduce on their original window do so cell for cell from those pulls. Readers fixed: the exploit alarm's fold prices, the replay real-card grade, the human study's enrichment, and the opener re-raise and re-jam fit exports.
- Second defect: a shown hand is a bet that was called, so a fold priced on shown hands overstates calling. Measured on Horse-only hands with every card known (`horse-shown-hands-bias.py`, folds with a top-30-percent hand, share of the final pot): cash flop bets under 0.7 pot +0.160 +/- 0.012 (n 388) and over +0.080 +/- 0.011 (158); turn +0.147 +/- 0.023 (191) and +0.093 +/- 0.016 (280), with a top-15-percent hand facing a big turn bet +0.210 +/- 0.036 (58); river big bets +0.047 +/- 0.026 (382). Raises: flop near zero (n 103 and 111), turn and river too few. Tournaments point the same way (flop small bets +0.160 +/- 0.025) but no cell has 100 folds.
- Fix: one condition for every reader (`scripts/ops/shown-cards-condition.sql`, `shown-cards.mjs`); the bias tool; and `horse-valuation-gate.py` refuses a check file that does not say whether it values a fold as a call and on whose cards, or that prices one on shown hands without a measured correction.
- Consequence: the exploit alarm can no longer confirm a flag from the folds to a bettor who took the pot, because he showed nothing. Such a flag stays UNCONFIRMED and is judged from the Horse calls and the shown hands.
- Guard: the law lists every source that names the facts table and a card column; the unit test drives the gate and the tool.
- Gap (open): the bias is measured for no-limit hold'em only; a PLO fold cannot be priced on shown hands through the gate.
- Gap (open): the committed opener re-raise tables (three default-off options, graded NOT MET) were fitted with people's hand classes shown or not (33 of 1,033 re-raisers); they are left as they are and must not be reused.
