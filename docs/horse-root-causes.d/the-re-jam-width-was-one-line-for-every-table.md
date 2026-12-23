---
group: Spins (spinsfix26, 2026-12-22)
options: [holdemTournamentOpenerCallsAReJamOnItsMeasuredRate]
guards: [server/src/engine/anOpenerCallsAReJamOnItsMeasuredRate.law.test.ts]
---

### The re-jam width was one line for every table (spinsfix26, 2026-12-22)

Found 2026-12-22 by the Spins audit (lane `spins26/REPORT.md`, mistake 1) and re-tested the same day with independent code (lane `spinsfix26`).

- Symptom: a Horse opens, one player re-raises all in, the Horse folds AJo at 21 big blinds, KQo at 13, 66 at 24. In Spins heads-up, 20 of 85 such folds (Nov 1 - Dec 22 2026) lose to the call even against the range of the measured width that is worst for the Horse's own hand: 28.5 +/- 12.1 bb, in both halves of the period.
- Why it broke: `holdemTournamentAllInCallIsPriced` gives every all in over one raise the top `REJAM_WIDTH` of hands, 18% at 8 big blinds to 6% at 25 (`HorseHoldemTournamentAllInCall.ts`). One line, written for multi-table play, for every format and table size. People in Spins re-raise all in 43% of the time at 10 to 15 big blinds heads-up and 32% at 15 to 20; in heads-up Sit & Gos 20% and 6%.
- Why it stayed: the price was graded on multi-table hands, where the line fits. The measured re-jam range of 2026-12-10 (`HorseHoldemTournamentRejamRange`) is read only with a raise-defence option on, is keyed by depth, seat and raise size, and pools Horses with people, so it could not see a format. The later options on the re-raised opener (#13844, #14038) price a re-raise that is not all in.
- Fix (default OFF): `holdemTournamentOpenerCallsAReJamOnItsMeasuredRate` reads the width from the measured all-in re-raise rate of the format, the players dealt and the depth, one standard error toward the engine's line, and scales it by the re-jammer's own record. Both directions: a heads-up Sit & Go folds more at 15 to 20 big blinds.
- Guard: `anOpenerCallsAReJamOnItsMeasuredRate.law.test.ts` (fails when the pick goes back to the fixed width), the table's repository fit (`holdem-tournament-opener-rejam-rate`) and its drift read.
- Gap (open): not graded. Against people the node is about twelve decisions a week.
- Gap (open): three-handed in Spins is not proven alone (7 of 56 folds, 6.1 +/- 4.7 bb), and against Horse re-jammers three-handed the people's width read -2.0 +/- 1.3 bb on five turned calls; the grade judges each format apart.
