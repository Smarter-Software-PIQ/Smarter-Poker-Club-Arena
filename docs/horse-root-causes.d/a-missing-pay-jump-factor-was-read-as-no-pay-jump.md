---
group: NLH Tournament Knockouts Near The Money (nashfin3, 2026-12-28)
options: [holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole]
guards: [server/src/engine/aKnockoutHeadPricesWhatABustCostsNearTheMoney.law.test.ts]
---

### Near the money and in it, the live knockout option added calls and first-in all ins as if a bust cost nothing extra: the pay-jump reader answered "not mine" and the price read "no pay jump" (nashfin3, 2026-12-28)

Found 2026-12-28 by PLO lane worker nashfin3 while measuring which near-the-money decisions no option covers, on the owner's order that Horses preserve and protect their stack near the money.

- Symptom: `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` (ON since 2026-12-24) turns a chart fold into a call or a first-in all in where the knockout prize pays for it. On 34 progressive and mystery events of Dec 6-21 (hands already seen, dealt before it went on), from the near-the-money line through the final table, it adds about 1,627 calls and 913 first-in all ins. At the price a bust really has there, about 262 of those calls (16%) and 451 of those all ins (49%) would not be added. Estimates: folds were sampled 1 in 10; the replay holds 199 and 97 of them. Before the money it is thin: 16 calls and 6 all ins replayed. This is a statement about the price, not a measurement of what those hands won or lost.
- Why, in the code: `priceHoldemTournamentPreflopAllInCall` and `holdemExactHeadOpenJam` asked `payJumpBubbleFactor` for the pay-jump factor and wrote `?? 1`. That reader returns null in every progressive and mystery knockout, by its own rule (its table does not price a head). In those two prices null therefore meant "another reader's business" and was read as "far from the money".
- How it came to be: the reader's stand-down (2026-11-15) was right for the push/fold table it was built for. The first knockout price (2026-12-13) reused the reader for its losses and kept the `?? 1` of the plain-event price beside it, where null does mean "no premium"; each successor copied it. In flat knockouts the reader answers, so nothing looked wrong there.
- Why no test saw it: the option's grade (2026-12-23) held 7 near-the-bubble and 2 final-table readings of prize equity, and its law plays with 40 players left and 6 paid. No case stood near the money.
- Fix: one reader for the price of a head, `knockoutHeadPayJump`. It separates three answers: no pay jump is live (1); live, with the Horse's own bubble factor, its premium at the share of the awards paid by place; live but not readable (null: no all in is added). The two prices read it. The option-off price, the charts, and every spot far from the money are unchanged. It can only take away an all in this option would have added.
- Guard: the law replays 12 real nodes, every stage, both decisions: the ones only the missing factor carried stay folded, the ones the true price carries are still added, the same hands far from the money are still added, and a live pay jump that cannot be read adds nothing and says so. The line where a pay jump is live is held equal to the reader's on every field size. A census of `payJumpBubbleFactor(...) ?? 1` in the head prices refuses a new one.
- Live count: `holdem_tournament_exact_head_{near_money,in_money,final_table}_{priced,added,removed,unread}_seen`. Unread above 1 in 20 of the priced at a stage means the reading is broken, not the hands.
- Gap (open): the chart's own calls and first-in all ins near the money in progressive and mystery knockouts still read chips only; two default-off options are designed for them.
- Gap (open): what these all ins are worth with the heads counted is not measured; the value measure does not exist yet. Play against people is not shown.
