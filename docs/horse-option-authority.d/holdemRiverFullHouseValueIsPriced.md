# holdemRiverFullHouseValueIsPriced: authority for the live switch

**State: LIVE ON (2026-11-21T01:19:04Z, audit #166, evidence #70, Horse SWITCH lane `01UxDLnM4cwZVwdaVF3xHY2s`, serving `e2140d2d1581`, 8/8 workers at +68s; default OFF in source, read `=== true`).** VERIFIER CONFIRM 2026-11-21T01:03:52Z (`session_01UxDLnLPjcC14fSouoKnY5C`, `runs/card30.jsonl`, 30 seeds x 6,000 pairs = 180,000 pairs / 360,000 hands): pooled `-0.0190 +/- 0.0643 bb/100` (`|z| = 0.30`), `272` priced-decided spots, `326` divergent pairs, `0` illegal/truncated/fallbacks (`EVEN: CONFIRMED`). +40 min live read PASS 2026-11-21T02:01:01Z: `holdem_river_full_house_lead_priced: 2`, `_check_priced: 2`, `_lead_unpriced: 1`, `0` config alarms/fallbacks/errors; confirmed picked up on `bb21dc82673` and `1a0a6047e1a`. Evidence MET (2026-11-21): mechanism, scope, receipts, tests, off-identity, 30-seed verifier confirmation (`EVEN: CONFIRMED`), +40 min live read PASS, and post-#11556 `HVH48-D` cash replay (`fixed 0; newlyWrong 0; changed 0; resized 2` of `2734`, `0` illegal) are verified.

Owner order it rests on, 2026-11-17 11:49 America/Chicago (verbatim): "a blanket rule shouldn't be allowed to effect a decision, they must all be done by math, gto, players hand or preceived range of hands as well as the opponents range of hand, equity, EV etc." Built by the Horse Switch lane (builder ROWFIX, 2026-11-18) from NLH-CASH improvement I1.

## What it does

`holdemRiverFullHouseValue` (on in production) leads a qualifying no-limit hold'em river full house (`HorseHoldemRiverFullHouseValue.holdemRiverLeadBoat`: out of position, the prior aggressor still to act, not an under-full, a trips-board boat or a board that plays) a fixed 70% of the time (`HOLDEM_RIVER_BOAT_LEAD_FREQUENCY`); nothing prices the lead against the check. With this option on as well, the boat leads exactly when EV(lead) > EV(check), with no random number (`holdemRiverBoatLeadPrice`):

    EV(lead)  = (1 - c) P + c (eq (P + 2s) - s)
    EV(check) = (1 - b) eq P + b (eq (P + 2s) - s)

- P: the pot; eq: the engine's river equity against his range;
- s: the lead the monster branch would size, at the midpoint of its mixed fraction (`max(sizeBase + 0.2, geomFrac) + 0.05`, or `sizeBase + 0.4` without a geometric size, times the exploit value-size multiplier), capped by both stacks;
- c: his share of river bets he calls or raises (`riverCall`); b: his share of spots checked to him that he bets (`betCheckedTo`). Each is the exploit layer's Beta posterior (`HorseOpponentExploit.statRead`, prior strength 6) on his decayed counters, centred on the population cell of the table's variant and size: `OPPONENT_EXPLOIT_ENVELOPE`, MEASURED 2026-10-16 from production (version `horse-population-2026-10-16`, 1,186,859 hands, 3,187,553 Horse seat-hands; nlh:short riverCall 0.4337, betCheckedTo 0.3115; nlh:hu 0.5144 and 0.2951). With no read the prior decides: at those cells it leads.

Stated assumptions, not measurements: his bet when checked to is priced at the lead's own size and hero calls it; a raise by either side is left out of both lines alike. The population cell is the HORSES' rates, not people's: against a person with no read the prior is the Horse figure. Heads-up only: with more than one opponent, or no cell for the table, nothing is priced and the boat keeps the check (receipt `holdem_river_full_house_lead_unpriced`), the line of the V11 initiative gate with the option off.

The option alone does nothing (it refines `holdemRiverFullHouseValue`). Off (absent or false): byte-identical, the 70% line and its random draw unchanged.

## Receipts

`holdem_river_full_house_lead_priced`, `holdem_river_full_house_check_priced`, `holdem_river_full_house_lead_unpriced` (with `holdem_river_full_house_lead_seen` beside every lead, as today).

## Tests

`server/src/engine/aHoldemRiverFullHouseLeadsForValue.test.ts`, describe "the priced lead": the closed form; off and unset equal the 70% line over 200 seeds and the option alone changes nothing; with no read the population cell prices the top boat into a lead on every seed; a measured barreler (bets 80% when checked to, calls 20% of river bets) gets the check and a measured calling station the lead; hands that do not qualify keep the off decision.

## Evaluation and live status

- **League evaluation (VERIFIER CONFIRM, 2026-11-21T01:03:52Z):** `nlh_river_full_house_value_is_priced` (`server/src/benchmark/HorseLeague.ts`; arm B `holdemRiverFullHouseValue`, arm A adds this option), verified by `session_01UxDLnLPjcC14fSouoKnY5C` (`runs/card30.jsonl`, 30 seeds x 6,000 pairs = 180,000 pairs / 360,000 hands): pooled `-0.0190 +/- 0.0643 bb/100` (`|z| = 0.30`), `272` priced-decided spots, `326` divergent pairs, `0` illegal/truncated/fallbacks -> `EVEN: CONFIRMED`.
- **Live activation (2026-11-21T01:19:04Z):** LIVE ON via audit `#166`, evidence `#70`, Horse SWITCH lane `01UxDLnM4cwZVwdaVF3xHY2s`, serving `e2140d2d1581`, `8/8` workers at `+68s`.
- **+40 min live read PASS (2026-11-21T02:01:01Z):** `holdem_river_full_house_lead_priced: 2`, `_check_priced: 2`, `_lead_unpriced: 1`, `0` config alarms/fallbacks/errors; confirmed picked up on `bb21dc82673` and `1a0a6047e1a`.
- **Audited-decision replay (2026-11-21, post-#11556):** scored on `HVH48-D` Hold'em cash (`2734` of `3891` decisions, `origin/main` `09986930d3db`, scorer `5302af2ab3e`): `0` action changes (`2` resizes, `0` fixed, `0` newly wrong, `0` illegal). The older `RIVER-FULL-HOUSE-REPLAY-20261115` subset has not been separately scored.

## Replay

Machine-read (README.md, "The Replay row"); a run row is written by the scorer and copied unedited.

- Replay: fixed 0; newlyWrong 0; changed 0; unchanged 2734; unjudged 0; set HVH48-D Hold'em cash vs people 48h; scorer 5302af2ab3e; source placed verdict-only; arm on vs off; replayed 2734 of 3891

- Graded-Code: sha256 04165ae3824985e20cd6275af9d1179ed0e75191201815a14731e63d2fcb5f3c; files server/src/engine/HorseHoldemRiverFullHouseValue.ts; graded 2026-11-21 on 09986930d3db

Pinned on 2026-12-26 (PLO lane, worker pin31; lead-27 ruling of 2026-12-26) without a new grade: the module hashes the same at `09986930d3db` and on main `5928508d2fa8`, so the module the recorded grade ran on is the module that serves today. The module was last changed by `cfc2df96fd6` (2026-11-19), before the verifier run; `09986930d3db` is the origin/main the audited replay above was scored on. THE LINE PINS THE MODULE ONLY. The place in `server/src/engine/HorseLogic.ts` that reads the option has no graded-region markers and is not hashed: a change there does not fail the build. It was compared by hand on 2026-12-26, at `09986930d3db` and at main `5928508d2fa8`: the 12 code lines either side of the one read are the same and the 13th line after it differs (`d34e1539e25`, 2026-12-05, declares a memo variable before the next `if`). `holdemRiverBoatLeadPriced`, the function that prices the lead, is identical; `exploitEnvelopeFor`, which it calls, was changed by #14547 (`8da15c645b9`, 2026-12-26) behind an option that is default OFF. What the rest of the decision feeds to these lines (the inputs computed elsewhere in `HorseLogic.ts` and the opponent records) was not traced. The date and the commit on the line are the grade's, written by hand: the tool prints the day and the checkout it is run on.

Run 2026-11-21 on `origin/main` `09986930d3db` (post-#11556 + #11622), scorer `5302af2ab3e`, base arm `off` = `prod-switch-20261121T1500Z.json` with `holdemRiverFullHouseValueIsPriced` set to `"off"` (keeping `holdemRiverFullHouseValue` `"on"`), arm `on` = `holdemRiverFullHouseValueIsPriced: "on"`, seeds `1,7,42`, opponent memory OFF (`mind: false`), `0` arm errors (scratch files with hole cards deleted after scoring). Unedited scorer line: `placed (verdict-only; 3891 audited decisions, 372 judged bad; joined by node: 2734 replayed, 1157 not replayed, base reproduces the recorded action on 2214): arm on changed 0 (0 more aggressive, 0 more passive), resized 2, illegal 0, refused 0, errors 0; fixed 0, newly wrong 0, still wrong 0, ok to ok 0, unjudged 0; judged bad left unchanged 226; no bb (the audit declares no EV model).` Differed from base on `2` of `2734` rows (2 resizes, 0 action changes, 0 newly wrong).

## Rollback

Set `holdemRiverFullHouseValueIsPriced` to `off` via the `horse-option-switch` CLI (`fn_ca_horse_option_switch_set('holdemRiverFullHouseValueIsPriced', 'off', '<actor>', '<reason>')`) to restore the base brain within ~30s; zero data migration needed.

## Note 2026-12-21: The Opponent Memory Of This Grade

Written by the PLO lane (lead-24 worker replayaudit24). It changes no verdict line above; the lead rules on verdicts. Record: `docs/horse-root-causes.d/a-grade-did-not-say-which-memory-it-replayed.md`.

- Memory its grade decided from: no opponent memory at all.
- Read again on seen hands (people cash hands Nov 22 to Dec 21 2026, 173,613 Horse decisions, today's switches, production against production without this option, changes that repeat over 15 seeds): changed decisions 5 with the pooled memory and no lifetime profile (how the lane's guard replays ran until this date), 6 with what a live Horse holds (his own view restarted at every engine boot, the opponents' lifetime profiles, the shown-bet records, the published settings); 5 are the same, 0 disappear, 1 appear, 0 become another action.
- Chips against people per changed decision, from the decision on: none valued then, none valued now; without the most frequent person none valued then, none valued now; against Horses -32.9 bb (one decision) now.
- Against no opponent memory at all (Nov 28 to Dec 21): 3 changes without memory, 5 with what a live Horse holds, 1 the same.
- Finding: **STANDS (too few to value)**. Six changes in 30 days.
