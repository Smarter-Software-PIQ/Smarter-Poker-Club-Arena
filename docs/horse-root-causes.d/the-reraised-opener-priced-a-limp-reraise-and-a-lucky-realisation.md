---
group: Hold'em
options: [holdemTournamentReraisedOpenerAllInIsRobustlyPriced]
guards:
  [
    aHoldemTournamentReraisedOpenerAllInIsRobustlyPriced.law.test.ts,
    aFinalStepOptionAnswerIsOneFunctionOfTheState.law.test.ts,
  ]
---

### Retired option (lane lead-23 reraise22, lead-24 reraise22b, 2026-12-18/20): the re-raised opener priced a limp-re-raise, replaced strong 4-bets and over-predicted its call

- The option was `holdemTournamentReraisedOpenerIsPricedBySize`. It was default OFF, had no switch row, and was retired on 2026-12-28; what it taught is kept here.
- Symptom: `holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer` (#13561) was graded once on Dec 17 hands: NOT MET on scope (hand 721d1ef3 seat 3: a limper re-raised the Horse's isolation raise and the option priced it) and on realisation (calls returned 0.849 +/- 0.617 bb less than predicted, n 1,228). Its chips were positive (+1.287 +/- 0.216, n 3,074), but its replacement of non-all-in 4-bets with aces, kings, queens and ace-king by a call lost -6.1 +/- 2.2 bb each (n 182, two days).
- Why and how (lane records `reraise22/WHY.md`, `reraise22/DROP.md`, `reraise22b/BARS-AMEND-2.md`):
  1. Scope: the node test counted raises and then read `preflopRoles()`, a map keyed by seat; a limper who re-raises has his limp overwritten, so a limp-re-raise looked like a re-raise of an open.
  2. Strong hands: the option could not make the 4-bet and priced only fold / call / all in, so a deep 4-bet with a premium hand became a call.
  3. Realisation: two thirds of the measured drop after Dec 13 was card luck after the money went in (run-out luck +0.207 bb per low stack-to-pot call in the fit window, -0.544 after); the table was fitted on raw results, so it inherited the fit window's luck. The range was also pooled across re-raise sizes (2.5 equity points too kind against 3.4x and over) and fitted as if it were the prior before card removal (card removal applied twice, about 0.0015 of equity).
- Fix: the exact public line (`reraisedOpenerExactLine`); strong hands never touched (`reraisedOpenerIsStrongHand`); the range and the fold to an all in keyed on the re-raise size; ranges counted before card removal; realisation fitted on luck-removed results on calls with play left; stand aside where the engine's own 4-bet line is measured to be worth more.
- Guard: the law test (721d1ef3 node untouched, strong hands untouched for every handed answer, independent arithmetic, one answer per state) and the generic final-step law.
- Before the grade: held out before any grade (B4d): +0.154 +/- 0.240 bb overall, -0.290 +/- 0.214 at stack-to-pot under 1.5 (n 6,619 calls, Dec 14 - Dec 18).
- Range by opener position (follow-up, lead-24 worker rangefix24): the leftover equity offset sat with the Horse's strongest hands (top 5% -0.022, n 4,511, held out Dec 14 - Dec 18). Cause: no range cell keyed the opener's position; re-raisers re-raise far tighter against early opens (mean strength place 0.080 against 0.134 late) and the Horse's top-5% hands are 28% of early opens against 10% of late ones, so the pooled cell priced the re-raiser too weak exactly when the Horse was strong (offset +0.022 / -0.012 / -0.033 by players acting after the open, 3 or fewer / 4-5 / 6 or more). Card removal is not the cause (blocker hands AA KK AK are less off than QQ JJ TT AQ in the same position). Fix: one more cell level under the size, the number of players who acted after the open (`reraisedOpenerPositionClass`). Held out: classes -0.002 / -0.008 / -0.010, top 5% -0.014, overall -0.0070 -> -0.0059.
- Gap (closed for the successor's own switch: `the-reraised-opener-range-was-not-calibrated-against-its-own-fit-sample.md`): an equity offset of about -0.006 against the re-raiser's real cards remained in this option's tables; bar B4b may fail on it.
- Gap (open): the grade's realisation bar measures raw chips, so a day of bad run-outs can still fail it.
- Result: `holdemTournamentReraisedOpenerIsPricedBySize` (the follow-up build of #13814, tree c769f2eac96c) was graded once on 2026-12-21 (hands dealt 2026-12-19 and 2026-12-20 Chicago): Evidence NOT MET on B4b only (the Horse's equity against the re-raiser's real cards minus the equity the option used, -0.0105 +/- 0.0014, n 10,916; outside the limit in every size class). The realisation this section is about passed (B4 +0.060 +/- 0.344 bb, n 3,765 held-out calls), and so did the chips (B3 +1.384 +/- 0.129 bb, n 7,125; people present +1.555 +/- 0.745, n 162), scope, strong hands (0 changed of 1,815) and HVH-TRN2 (39 fixed, 35 newly wrong). The option stays OFF; the verdict is in its authority file; the per-hand-class successor (#13844) is graded on hands from 2026-12-21.
