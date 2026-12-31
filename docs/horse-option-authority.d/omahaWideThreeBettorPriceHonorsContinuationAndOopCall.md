# omahaWideThreeBettorPriceHonorsContinuationAndOopCall: authority for the live switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `supabase/migrations/20261229200309_horse_option_register_omaha_wide_three_bettor_price.sql`. Not graded yet: Evidence NOT MET. This file does not switch anything on.

## What it does

Fixes two interacting preflop folds against an observed wide 3-bettor or 4-bettor in single-board high Pot-Limit Omaha (`PLO4`, `PLO5`, `PLO6`, cash and tournament; root-cause record `docs/horse-root-causes.d/omaha-wide-three-bettor-price-stacked-margins-and-oop-overturn.md`, helper `server/src/engine/HorseOmahaWideThreeBettorPrice.ts`, wired in `server/src/engine/HorseLogic.ts`):

1. **Leak A — V38 `maniacPrice38` double-counted margin & non-monotonic continuation fold (`HORSE-FIX-LIST` row 96)**:
   - On non-all-in preflop 3-bets and 4-bets (`!variantPrice38`), an unknown opponent bypasses `V38` and uses the standard Omaha range defense (`relief3` pot-odds relief), continuing (`call`) with playable continuation hands (`As-Jc-Jh-Th-8c`, `Ad-7h-6d-5d-4h`, double-suited rundowns, nut-Ace suited hands).
   - Once `observedManiacRaiser === true` and `omahaManiacReRaiseWidthMeasured === true`, `V38` entered `maniacPrice38` and double-counted (Class K5) full unscaled `dominationMargin38` (`4/6/8` percentage points in `PLO4/PLO5/PLO6`) on top of unscaled `v53Realization` (`10` percentage points out of position, `5` in position), demanding `+16` to `+19` percentage points over pot odds (`50.8%–52.8%` required equity on `33.3%` pot odds) and folding `45%–51%` equity hands that continue against an unknown 3-bettor (`95` high-equity `p.price_fold` folds in PLO5 cash, `19` in PLO6 cash, `14` in PLO6 tournaments across Dec 15–29, 2026).
   - When `omahaWideThreeBettorPriceHonorsContinuationAndOopCall === true` and `maniacPrice38` refuses a call (`!callIt`) without taking V53 4-bet pressure (`!v53FourBet`), `wideThreeBettorCallRequiredEquity` computes a single non-double-counted SPR-, position-, and measured-width-scaled call price anchored to the people-measured postflop realization curve (`effSpr / (effSpr + k)` with half-depths `k = 2` in position and `k = 5` out of position). If the hand's equity against the measured wide 3-bet range clears that single price AND the baseline unknown-opponent preflop range defense would continue (`call` or `raise`), the Horse honors the continuation as a call (`branch: 'p.price_wide_three_bettor_call'`) rather than playing tighter against a proven wider 3-bettor than against an unknown 3-bettor, while standing aside whenever `omahaReraisedPotFoldReraiseIsPriced` prefers a priced 4-bet over calling, requiring Hero's own prior preflop raise and closed behind action when out of position, and requiring a multi-street OOP playability anchor (`hasOopWideDefensePlayability`) above `effSpr > 2.0`.

2. **Leak B — `omahaOopReraisedPotStrongRange` overturning V38 maniac-priced calls in `PLO4` and `PLO5` (`HORSE-FIX-LIST` row 97)**:
   - `omahaOopReraisedPotStrongRange` exempted measured maniacs (`maniacRaiseWidth(raiserRead) !== null`) only when `gameVariant === 'plo6'`, leaving `PLO4` and `PLO5` out-of-position Horses at deep stacks (`200–800 bb`, where `RERAISE_CALL_DEPTH_COST.oop = 0.70` demands `61%–69%` equity) to compute a positive V38 maniac-adjusted `p.price_call` (`53%–59%` equity vs `33%–39%` pot odds, e.g. `Ks-Kd-8c-8d-2c` `55.0%`, `Ah-Kc-Kh-3s-2s` `53.4%`, `Ah-Qh-Tc-7c-6d` `57.8%`) and have `omahaOopReraisedPotStrongRange` overturn that priced call into an unpriced depth-bar fold (`15` `p.price_call` and `1` `p.price_pressure_four_bet` decisions in PLO5 cash, `125.4 bb` raw call EV).
   - When `omahaWideThreeBettorPriceHonorsContinuationAndOopCall === true`, `omahaOopReraisedPotStrongRange` extends the measured-maniac V38 `maniac_price` call exemption across single-board high `PLO4`, `PLO5`, and `PLO6` whenever `omahaReraisedPotFoldReraiseIsPriced` would not promote the fold to a higher-EV priced 4-bet.

Default OFF in source (read `=== true`). On live only by an option-switch row whose note cites this file and its sha256. Instant rollback (`off`, ~30 s) applies if harm is established.

## Pre-registered forward grade bars

Pre-registered before any option code was written in `/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/maniac3bet29/BARS.md`:

- `BARS.md` sha256: `518c03fde887e69864ced2632df89cc661e440940a93f56d9a426477fb34abea` (timestamped `2026-12-29T19:45:32Z`, verified `VERDICT: CLEAN`).
- Unseen forward grade window opens `2026-12-30 00:00 America/Chicago` and closes after 7 days (`2027-01-06 00:00 America/Chicago`) and at least `60` acted `maniacPrice38` / OOP reraised-pot wide-3-bettor nodes in human Omaha hands.

## Prior anchor

- Baseline: With no opponent record (`raiserRead` absent or unmeasured, `maniacRaiseWidth(raiserRead) === null`), neither path activates (`maniacPrice38` does not fire and the call required equity is anchored strictly to the break-even pot-odds rate `toCall / (potBeforeCall + toCall)` plus rake and single-counted SPR-scaled postflop realization `effSpr / (effSpr + k)` with `k = 2` in position and `k = 5` out of position).
- Population weight: Zero Horse-field population fold or 3-bet rate is fitted into the call price (`weight = 0`, never widened from a mis-playing or over-folding Horse population); the SPR half-depths (`k = 2` IP, `k = 5` OOP) come solely from people-hand postflop realization measurements and are bounded by a monotonic realization relief cap so wider measured 3-bet bands only reduce duplicate domination tax rather than dropping below pot-odds + realization cost.
- Own record: Only the specific opponent's own public preflop re-raise record (`observedManiacRaiser` and `maniacRaiseWidth(raiserRead)` from the Horse's own observed sample on that seat/player) enters the wide-3-bettor range sample and width relief (`excessWidth = clamp(maniacWidth - 0.12, 0, 0.28)`).
- No unshown cards: Fitted and evaluated strictly on public preflop actions, public pot/stack geometry, and Hero's own hole cards (`MonteCarlo` against the opponent's top-`maniacWidth` hand-order band); no unshown opponent hole card is ever read.

## Receipts

Declared in `scripts/ops/horse-option-acted-receipts.d/omahaWideThreeBettorPriceHonorsContinuationAndOopCall.json`:

- Seen receipts: `omaha_wide_three_bettor_price_continuation_seen`, `omaha_wide_three_bettor_oop_call_honored_seen`.
- Acted receipts: `omaha_wide_three_bettor_price_continuation_called`, `omaha_wide_three_bettor_oop_call_honored`.
- Decision branch on Leak A continuation call: `p.price_wide_three_bettor_call`.

## Tests

- `server/src/engine/omahaWideThreeBettorPriceHonorsContinuationAndOopCall.law.test.ts` (`11/11` passing: Leak A PLO5 cash hands `63740460` and `63739713`, PLO6 cash, PLO6 tournament, weak-trash refusal, monotonicity invariant, Leak B PLO5 cash hands `63740547` and `63732216`, PLO4 deep-stack OOP call, unknown non-maniac OOP depth fold preserved, NLH/Hi-Lo non-scope exclusion, zero randomness and player-ID invariance).
- `server/src/engine/omahaWideThreeBettorPriceHonorsContinuationAndOopCallIsFast.law.test.ts` (`1/1` passing: relative runtime `1.082x` <= `1.5x` ceiling).

## Replay

Machine-read (`server/scripts/audited-decision-replay.ts --row on` on `HVH48-PREFLOP-A` and `HVH48-PREFLOP-B` replayed through `audited-node-option-replay.ts` with `--history` and `--observer-boots`, copied unedited):

- Replay: fixed 0; newlyWrong 0; changed 2; unchanged 1209; unjudged 2; set HVH48-PREFLOP-A; scorer e04be4d522e; source placed verdict-only; arm on vs off; replayed 1211 of 1211; memory per-horse
- Replay: fixed 0; newlyWrong 0; changed 1; unchanged 2171; unjudged 1; set HVH48-PREFLOP-B; scorer e04be4d522e; source placed verdict-only; arm on vs off; replayed 2172 of 2293; memory per-horse

## Off Status

- Off status: booked 2027-01-06. Pre-registered /Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/maniac3bet29/BARS.md (sha256 518c03fde887e69864ced2632df89cc661e440940a93f56d9a426477fb34abea) opens its 7-day unseen forward grade window on 2026-12-30 00:00 America/Chicago and grades once on or after 2027-01-06 00:00 America/Chicago; stays OFF until graded.
