# Promo chip rules in plain words

Owner request, December 22, 2026 (Dan): "players are saying its confusing... how do you simplify
this and make it easier to understand?" and, on the new wording, "MAKE SURE THE FIRST LETTER OF
EVERY WORD IS CAPITALIZED".

The 2x and 4x play-through rule is unchanged. Only the words a player reads changed. The Terms Of
Service wording (`promoPlayThroughTerms.ts`) and the sender terms are untouched.

## What changed

- **Promo Chip Rules page** (`/legal/promo-chips`): one sentence on top ("Promo Chips Are Free
  Chips To Play With. Pay Rake And Tournament Fees, And They Become Chips You Can Cash Out."), then
  three steps with the player's own numbers: Play Right Away, Pay N In Fees to cash out what was
  won, Pay M In Fees to cash out the free chips too. The two side-by-side "2x" and "4x" meters and
  their multiplication lines are gone. "Which Fees Count?" became "What Is A Fee?", and the
  questions are answered without "principal", "targets" or "qualifying".
- **Wallet promo progress**: "Promo Principal (4x)" is "Your Free Chips"; the "To Go / Locked" line
  reads "Pay N More In Fees To Cash Out M Free Chips"; the profit line reads "Your Winnings: P% ...
  Pay N More In Fees To Cash Out Your Winnings".
- **Cashout refusal** and **expiry banner**: say how many more fees to pay, in the same words.
- **Wallet link, menu entry and page description**: no longer say "2x / 4x".

## Not changed

No amount, target, lock, expiry or database function. The in-app notices written by
`fn_ca_promo_emit_notice` still use the older wording; that is a database function and follows in
its own migration.

## Proof

`tests/components/promoChipRulesPage.test.tsx` now pins the three steps for 10, 25, 50 and 100
chips and that the public page carries no "2x", "4x", "Principal" or "Qualifying". The wallet,
cashout and banner tests pin the new sentences.
