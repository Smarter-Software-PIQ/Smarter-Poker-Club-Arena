# holdemCashPreflopAllInCallIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261222071133_horse_option_register_cash_preflop_all_in_call_priced`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/cashjam24/BARS.md`, sha256 `fa239ad8a2230c485c5d9f2afc233933bab18383d40a44f58973e267a3056709`; amendment `cashjam24/BARS-AMEND-1.md`, sha256 `a3144ef04b160dc8f1ebfc1be4a5c51bc7918d487a9e6be7501bdd2b47ef211f`, stricter, written after the first code and before any hand of the window; amendment `cashjam24/BARS-AMEND-2.md`, sha256 `90be6b288d5a69163a8884f6da2efe344c98fa6ff104f5089da16353980c0bd6`, narrower, same terms), on hands dealt from 2026-12-23 00:00 Chicago; one grade, read at pre-set looks, runs from `cashjam24/RUN-GRADE.sh`. Nothing here claims MET.

Built 2026-12-22 by lane lead-24 worker cashjam24 from the week's cash audit (`cashpre24/REPORT.md` leak 1) and its independent check (`jamcheck24/LOG.md`). Root cause: `docs/horse-root-causes.d/the-cash-preflop-all-in-call-never-read-the-price.md`.

## What It Does

No Limit Hold'em cash tables (not Lightning), one board, preflop, 3 or more dealt in; not All-In-Or-Fold, no straddle, no bomb pot. The last step of a decision, only where the Horse is last to act against ONE player who is all in on a full raise (code: `HorseHoldemCashPreflopAllInCall.ts`, `HorseLogic.holdemCashPreflopAllInFinal`).

1. **Role of the all-in** from public actions: an open, a first re-raise, or over a 3-bet. A 5-bet or later is not measured (6 loose people in nine weeks) and passes through.
2. **The all-in player's public record**: the stored floor-wide profile the decision already carries on every worker (`horse_exact_profiles.long_counters`, by accepted-hand broadcast and by the saved row read at the deal), his row of this ring size plus his other ring size. Not the deciding Horse's own view, which holds a median of 4 hands. Under 20 straight hands of evidence, or a shrunk VPIP under 0.38, the decision passes through. Looseness = (VPIP hands + 16 x starting guess) / (hands + 16), the starting guess being `SCOPED_SHRINK_PRIOR` for the table size.
3. **The price**: call / ((contestable pot + call) x (1 - rake and jackpot share)), the engine's own figures, side pots capped at the Horse's stack.
4. **The answer**: the equity of the Horse's hand class against that role's measured range, less 0.057, beats the price by 3 points: call; else fold. The 0.057 is there because the table holds shown hands and a shown all-in is one somebody called: on Horses' all-ins, where every card is known, equity against the called ones overstates the equity against the actual cards at last-to-act folds by 0.057 +/- 0.014 (111 folds, 69 jammers). That people's uncalled all-ins differ the same way is assumed, not measured. One answer whatever was handed in. The fixed strength bar and the 30% / 35% stack cap are not read at these nodes.

Everywhere else, tight and unknown jammers first of all, the bars decide as before: Horses' own jams are far stronger (AQo has 0.33 against them, 0.55 against loose people). Lightning passes through because Horses are held to a minimum VPIP there and read as 0.38 to 0.41: in the development window all 46 Horse all-ins that read as loose were in Lightning and none was at a table. Heads-up tables pass through because Horses' own heads-up VPIP is above the line. The size of the jam was tested and moves nothing (AQo 0.56 / 0.61 / 0.50 / 0.62 at under 15 / 15-40 / 40-75 / over 75 big blinds), so it enters only through the price.

## Prior anchor

- Baseline: the engine's existing preflop answer (fixed bars and caps), kept at every node the option does not price.
- Population weight: `HorseHoldemCashPreflopJamRanges.json`, people's shown all-in raises 2026-10-19 to 2026-12-21 (Chicago) by loose people, each person counted once; a role is pulled toward all roles together with 6 people of weight; a role under 5 people is refused. Starting guess of an unread player: the engine's table-size prior, and below 20 hands no read at all.
- Own record: the all-in player's stored public VPIP decides only whether the loose range applies; his own shown hands are not read.
- No unshown cards: the table holds hands tabled at showdown only; at a decision the engine reads public actions, stacks, the public record and the deciding Horse's own cards.

## Evidence

Not graded. Development figures (2026-11-01 to 2026-12-21, hands that found and tuned the option, never grade evidence; the all-in person left out of his own range, the shown-only bias taken off): 13 folds become calls worth +168 +/- 40 bb (range error by person and the bias error together; +158 without the most frequent person). The folding Horses' own cards are stored from 2026-11-21 only, so that is one month, about 40 bb a week. Folding is worth 0 and calling is valued on the same 13 decisions: +44 on the 4 through Dec 6 and +125 on the 9 after; a range fitted on either part prices the other part's folds above 0. On the 16 calls really made in scope, realised minus valued is +0.6 +/- 5.6 bb and +0.004 +/- 0.048 of equity. Of the same decisions, 3 calls become folds, 0 folds to Horses' all-ins change. The shown-only correction took away about two fifths of the first estimate. Predicted equity against realised on 25 called all-ins +0.011 +/- 0.042. The stored record was rebuilt from hand history for 187 people: count ratio 0.999, VPIP difference 0.008. At the last-to-act folds to people's all-ins, 81% had 20 hands of public record.

## Replay

- Replay: NOT RUN (the audited sets hold no cash fold to a loose player's all-in with both hands known; the lane's one grade reads the recorded decisions of the window)

## Tests

`server/src/engine/aHoldemCashPreflopAllInCallIsPriced.law.test.ts` and `server/src/engine/everyPreflopAllInDecisionReadsThePriceOrSaysWhyNot.law.test.ts`; the generic final-step law `aFinalStepOptionAnswerIsOneFunctionOfTheState` covers the option.

## Off Status

- Off status: booked 2027-01-11. cashjam24/RUN-GRADE.sh, tried weekly to 2027-04-30.
