---
group: PLO6
options:
  [
    plo6RiverFacingBetIsPricedOnShownHands,
    plo6RiverFacingBetIsCompositionPriced,
    plo6FacingBetIsLinePriced,
    plo6FacingBetIsPriced,
    plo6FacingBetIsPricedV2,
    plo6EquityBudgetIsMeasured,
  ]
guards:
  [
    aPlo6RiverFacingBetIsPricedOnShownHands.law.test.ts,
    aPlo6RiverPricingReadsNoOtherGame.law.test.ts,
  ]
---

### The PLO6 river facing-bet family: why each build failed, the judge, and the guards (plo6river24, 2026-12-20)

Owner orders (standing): PLO6 is audited and improved fully; Horses decide from the math (price, cards, measured data on the bettor), never from blanket rules; "in PLO6 if it's not the nuts it's probably not good" describes the game, it is not a licence for a fixed fold; identity (person vs Horse) never selects a strategy.

- Symptom (Dec 8 lane audit): Horses fold 73-85% to PLO6 river bets at every size where break-even is 20-52%; the calls they make win 17% (24% needed), usually second-best of the same kind. Source: V58/V59 (fold when one random six-card hand beats the Horse 15% / 30% of the time and the price is over 0.10) and the paired-board fold; neither reads the price beyond 0.10 or the bettor.
- Why each earlier build failed, and the guard that now rules the cause out:
  1. **A hand-set range** (`plo6FacingBetIsLinePriced` #12988, `plo6FacingBetIsPriced`): value share and bluff weight were priors nobody measured; 8 wrong per 1 fixed, cost 7x. Guard: the successor reads a measured table only; the table's provenance (fit script, events) is in its doc.
  2. **A borrowed cross-game range** (`plo6RiverFacingBetIsCompositionPriced` #13010): PLO6 cells were thin, so it read PLO4/PLO5 cells, whose bettors bet weak hands far more often (weakest bin 45% vs 3%); -29.8 +/- 2.1 bb/100 against a value-only bettor. Guard: `aPlo6RiverPricingReadsNoOtherGame` test 1 (no PLO6 pricing source or table reads a PLO4/PLO5 cell; the three OFF builds that do are listed and asserted to still do).
  3. **One player supplying the data** (every PLO6 people river cell 49-80% one player; one player supplied about 95% of PLO6 data): Guard: the same law, test 2 (no cell the engine may read has one player over 0.30 of its wagers or read hands, or under 20 players; the reader refuses such a cell even when the table marks it usable; the fit counts each player once).
  4. **A rule that ignores the price overriding the priced answer** (V58/V59, the paired-board fold). Guard: the same law, test 3 (with the successor on, its priced call is the final answer on every seed at real nodes; the paired-board fold stands aside where the call is priced; the price is the outermost answer of the chain).
  5. **A biased sample of shown hands** (found 2026-12-20 in the successor's own first table): wagers answered by a raise and later folded were put in the weakest bin (the #13010 rule). After a raise, whether the bettor's hand is seen depends on his hand, so that sample is not his range: the table was 14% too weak and its added calls lost 4.8 bb each on Dec 14-20 (n 563). Fixed at the source: only wagers answered by a call are read (the caller answered without seeing the cards). Guard: the fit script's input contract (R/U/F are dominance-only), its doc, and the held-out check recorded in the authority doc.
  6. **Equity noise / the equity budget** (`plo6EquityBudgetIsMeasured`): see the judge below.
  7. **River bluffs v1/v2** are not this family's facing-bet path (separate root-cause files).
- **The judge (resolved 2026-12-20, plo6river24 step 2).** The equity-budget build read 405 fixed / 142 newly wrong against a 20x large-sample reference but 10 fixed / 98 newly wrong against the HVH48 auditor C replay. Re-decided all 108 judged replay changes over 40 seeds in four arms (off, on, 20x, 60x): 67 of the 98 "newly wrong" are checked-to bet/check decisions (not equity against a price) and none is a river facing bet; the option-off arm reproduces its own audited action in a median 53% of seeds, and 85 of the 98 sit at nodes where it does so in under 75%: the replay's three-seed modal is a coin flip of a mixed decision, and a verdict-only scorer counts any flip away from an "ok" action as newly wrong. At 60x the 98 split ON right 36, OFF right 26, indifferent 36 (within 2 x 2 SE). The audit replay was the wrong judge for that build; the reference measured a different set (facing bets only). **Rule for every later PLO6 grade:** a change is judged only where the option-off arm is seed-stable (the same action on every grade seed; for the audited set at least 36 of 40 seeds); "right" is the action with the higher EV by exact (river) or large-sample equity, with its standard error stated, against the stated range at the stated price, and no decision is made inside that error.
- Gap (open): the successor has no per-bettor record (none of PLO6 river shown hands exists in the engine); its table is about 95% Horse bettors because no person cell is measurable (at most 16 read players); on held-out data it is still optimistic (predicted 0.50, realised 0.36). A value-only bettor bar over all nodes fails by construction for any population-range price that adds calls.
