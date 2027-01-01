---
group: Spins (spinsfix26, 2026-12-22)
options: [tournamentBubbleNeedsAPrizeBelowFirst]
guards: [server/src/engine/aBubbleNeedsAPrizeBelowFirst.law.test.ts]
---

### Heads-up for one prize was told it was the bubble (spinsfix26, 2026-12-22)

Found 2026-12-22 by the Spins audit (lane `spins26/REPORT.md`, section 3.2) and re-tested the same day with independent code (lane `spinsfix26`).

- Symptom: every heads-up Horse decision of a one-prize Spin (11,557 of 11,557 stored Hold'em decisions, Nov 1 - Dec 22 2026) and of a heads-up Sit & Go (2,290 of 2,290) carried `nearBubble: true`. The Hold'em bubble overlay then checked one pair on wet turns and rivers when covered with 15 to 45 big blinds: 83% +/- 2 checks heads-up (n 230) against 61% +/- 3 in the same spot three-handed (n 212).
- Why it broke: `TournamentBrainContext` computes the flag as "not in the money and players left at most max(paid + 1, ceil(paid x 1.15))". The `paid + 1` term is right for every event with a prize below first and wrong for one prize: 1 paid, 2 left is true. The line counts places; it never asked whether surviving is worth anything. With one prize, and with two players left under any payout, prize equity is linear in chips.
- Why it stayed: the readers that price risk were each guarded on their own (the risk premium, the bubble factor and the pay-jump readers return chips with two left), so the flag looked harmless. The overlay and the other flag readers had no such guard, and nothing compared the flag with the payout.
- Fix (default OFF): one statement, `tournamentBubbleFromPayout`: the line, refused only for a complete context with one paid place, two players left and a prize curve that pays first place alone. It is computed from fields the context already carries, so the context file is unchanged; with `tournamentBubbleNeedsAPrizeBelowFirst` on the whole decision reads it in place of the flag.
- Guard: `aBubbleNeedsAPrizeBelowFirst.law.test.ts`: every paid / left pair, the linearity computed in the test, every Spin multiplier's real payout, and the decision with its RED arm.
- Also reached by the same flag, all fixed by the frame: `HorsePreflop` (the Omaha full-table small-blind steal stands aside on the flag), `GtoDecisionContext` (the stage reads "bubble"), `HorseAdaptiveObservation`, and the other `nearBubble` readers of `HorseLogic`. Not a decision and not changed: the public stage recorded with each hand and the hand-review flag (`ServerTableEngineSettlement`) still carry the old line.
- Second mistake, in the fix itself (found 2026-12-28 by ops29, before its window was read): the first version asked the paid line for "a place below first". In a satellite that line counts SEATS, by design since 2026-12-08, so one ticket with a left-over cash place read as winner takes all although second place is paid; and it acted on a context that was not complete. Why it stayed: every law case gave the statement three numbers and no satellite and no status, so the law agreed with the code about a fact neither had looked at. Now the awards are read from the prize curve and the status is asked; the law derives the two satellites from real award rows through the engine's own `deriveContext`, and each missing figure keeps the flag.
- Gap (open): not graded; the cost of the lost bets is not measured.
- Gap (open): `satelliteProvisionalPlan` computes the same line for a provisional plan (one seat, two left); it is data for an option that is off and is not changed here.
- Gap (open): the overlay also fires in the money (`inMoney`), heads-up for the last two prizes included, where chips are linear too; that is the overlay's own rule and is not changed here.
