# Promo notices name the quarters

20261224210848 unlocks a promo a quarter at a time. The notices still named only the whole bill, and told a player who never deposited to wait for his winnings before cashing out.

- A new promo's notice says what each quarter costs and frees: "Every 100 In Fees Unlocks 25."
- The halfway and almost notices say "The Rest Of Your Free Chips".
- The unlocked notice no longer says cash outs open only after the winnings are paid for.
- Plinko balls under one chip join the day's shared promo, like the other games' small prizes. The game's notice adds up its own balls.

`tests/promo-notices-state-the-rule-the-cash-out-enforces.law.test.ts` pays exactly what each notice says, under the quarter rule. `tests/promo-unlock-rules.law.test.ts` plays a Plinko game of small balls.

Goes after #14326 and #14337.
