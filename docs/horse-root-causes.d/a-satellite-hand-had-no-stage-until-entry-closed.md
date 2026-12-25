---
group: NLH Tournament Short Stacks (shortstack24, 2026-12-21)
options: [satelliteContextReadsThePlanThePoolFundsNow]
guards: [server/src/engine/aSatelliteHandIsNeverDealtWithoutAStage.law.test.ts]
---

### A satellite hand had no stage until entry closed (satshort24, 2026-12-22)

Found again 2026-12-22 by the week's loss audit (lane `nlhtrnloss25/REPORT.md`, section 5): in five satellites with a person 89 of 121 hands carried no tournament stage.

- Symptom: From 2026-12-04 to 2026-12-22 9 AM Chicago, 95,291 of 115,333 satellite hands (83%, Horse-only included) were dealt with the stage `context_incomplete`: 94,317 before entry closed, 949 in the two minutes after it, 25 later, in all No Limit Hold'em and Omaha satellites. In every other format 907 of 827,928 hands (0.1%), 902 of them in the minutes of the hourly break. In those hands players left, places paid and the satellite flag are missing, so the prize reads, the value step and its guard stand aside and the Horses play chips in a seat event.
- Why it broke: `TournamentBrainContext.deriveContext` calls a satellite's context complete only from its frozen award plan (`tournament_satellite_entitlements`), and the materializer writes that when entry closes, 30 to 80 minutes into play. Until then the context carries `satellite_award_depth_unavailable`. Every other tournament computes its paid places from today's field while entry is open; the satellite alone was refused, because its plan is an immutable record and "provisional" had no name.
- Why it stayed: the cause was found on 2026-12-10 (`satellite-context-and-locked-seat-calls-answered-in-chips.md`) and repaired inside `satelliteSeatEquityDecidesBeforeChips`. That option was shelved for its speed and took the repair with it. The refusal named no input: `context_incomplete` in a hand's record did not say which, so the audit of 2026-12-22 had to guess again. #13960 (players left is the recorded field) does not change this: it corrects the count, not the missing plan.
- Fix (record, no decision changes): the public stage of such a hand names its missing inputs (`issues`) and carries a declared `provisional` stage: the seats the pool funds now, the fewest the final plan can give, the field as it stands and the entry flags, with no in-the-money or bubble flag. `status` stays `unavailable`, so no reader can take it for a final one. A hand running through the hourly break (its level clock paused, 0.1% of the other tournaments' hands) declares its stage the same way.
- Fix (decision, default OFF): `satelliteContextReadsThePlanThePoolFundsNow` lets the whole decision read the completed context. The repair now stands on its own, tied to no strategy option. While entry is open nobody can wait for a seat, so there is no bubble, no seat lock and nobody in the money.
- Guard: `aSatelliteHandIsNeverDealtWithoutAStage.law.test.ts`, and the lane's daily count of hands without a stage by format (`RUNBOOK-DAILY.md`).
- Gap (open): the option is not graded. Its grade must replay the stage the hand really had, which is recorded only from the release that carries this change.
- Gap (open): the short-stack prices for all-ins, satellites included, still stand aside while entry is open: a bust can be bought back.
