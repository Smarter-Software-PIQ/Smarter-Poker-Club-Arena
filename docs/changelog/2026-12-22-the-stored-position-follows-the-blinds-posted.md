# The Stored Position Follows The Blinds Posted (2026-12-22)

PLO/NLH Strategy lane, lead-24, worker evfix25. Hand-integrity audit finding 5. No live decision changes: the only decision-side reader (`fn_horse_own_public_history_read`) checks that the name is a known one and uses nothing else of it.

- **Wrong:** in tournament hands whose small blind is dead (about 2 to 4 in 100), the results table stored every position one seat off: the big blind as SB, the first to act as BB. The steal and blind-defence flags followed.
- **Why:** the position was counted from the button, without the blinds the hand posted.
- **Change:** the posts come from the hand's own action log, and the names from the shared source `HorseSeatRoles.ts`. Hands with both blinds posted are named exactly as before.
- **Not changed:** rows already stored. 8,740 seat rows of 1,236 hands with a person carry the old name.
- **Test:** `theStoredPositionFollowsTheBlindsPosted.law.test.ts`.
