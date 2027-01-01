# opponentRecordSoftTendencyPriorShiftsRareSpots: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: **Evidence NOT MET**. Pre-registered unseen-window grade bars hash (`BARS.md` sha256, locked 2027-01-01 before any option code or window hand): `577e89e1f9e905db849abab3eacf79ec456e77f2dd9758bbef8a43cea14734bd`. This file does not switch anything on.

Fitted population table: `SOFT_TENDENCY_ARCHETYPES` in `server/src/engine/opponentRecord/HorseOpponentSoftTendencyPrior.ts`, reproducible via `scripts/ops/opponent-soft-tendency-prior-fit.mjs` strictly on real human players (`is_horse IS NOT TRUE`, `wm_ms < 1798783200000`, 950 human profiles, 667 with at least 8 hands, 155,253 human hands across NLH, PLO4, PLO5, and PLO6).

## Why

During Hands 5 to 80 against a new or lightly observed opponent, fast high-opportunity public stats (`vpip`, `pfr`, `rfi`, `betCheckedTo`) accumulate 8 to 60 observations while rare deep-tree spots (`threeBet`, `foldTo3Bet`, `foldToBet`, `riverCall`) still hold 0 to 5 observations. Previously, once raw sample floors withheld a rare-spot read or started from a flat baseline prior, an observed `85/55` hyper-loose aggressor, a `75/8` loose-passive calling station, and a `16/12` tight player all received the same flat starting prior in thin rare spots until each rare spot independently accumulated 8 to 30 observations.

At the same time, hard-bucketing or stereotyping players fails whenever a hybrid player deviates across streets (for example, a loose `70% VPIP` preflop entrant who plays tight on the river). The mathematically optimal synthesis is a continuous Empirical Bayes soft tendency-cluster prior that shifts ONLY the starting prior on thin rare spots and smoothly washes out to 0% cluster weight and 100% individualized memory as the opponent's own observations in that exact spot grow.

Root cause: `docs/horse-root-causes.d/new-opponents-with-clear-fast-tendencies-kept-a-flat-prior-in-rare-spots.md`.

## What It Does

With `opponentRecordSoftTendencyPriorShiftsRareSpots === true` (and listed in `OPPONENT_RECORD_CONSUMERS` in `server/src/services/OpponentHudStore.ts`):

- **Store delivery**: when this option has any non-off switch row (`on`, `shadow`, `on_shadow`, or active split trial), `OpponentHudStore` attaches `{opponentRecord}` to PLO4, PLO5, and NLH (cash and tournament) decision snapshots from Hand #1; PLO6 `{opponentRecord}` delivery remains gated exclusively by `OPPONENT_RECORD_SIX_CARD_CONSUMERS` (`plo6OpponentRecordStartsFromHisSharedRecord`), while the soft tendency prior operates across all 4 families (`NLH`, `PLO4`, `PLO5`, and `PLO6`, cash and tournaments) from `{opponentRecord}` when installed plus current-session `ExploitCounters`.
- **Continuous 5-archetype soft responsibility mixture** (`softTendencyMixtureOf` in `server/src/engine/opponentRecord/HorseOpponentSoftTendencyPrior.ts`): computes shrunk family-baseline-centered logit deviations on `vpip`, `pfr`, `rfi`, and `betCheckedTo` and evaluates continuous diagonal-Gaussian softmax responsibilities across `tight_passive`, `tag`, `loose_passive_station`, `hyper_lag_maniac`, and `aggro_jammer` with zero discrete VPIP or PFR cliffs.
- **Rare-spot starting prior shift and 100% individualized takeover** (`softTendencyRareSpotOf` wired into `OpponentRecordDecision.decisionSharedRateOf`, `HorseMind.foldTo3BetOf`, `HorseMind.bandFor`, `HorseMind.postflopFoldShift`, `HorseMind.omahaEvFoldMulOf`, and `HorseMind.readExploit`): shifts the starting prior on `threeBet`, `foldTo3Bet`, `foldToBet`, and `riverCall` with smooth fast-evidence gate `n_fast / (n_fast + 12)` and smooth individualized takeover washout `8 / (n_ind + 8)` plus conjugate Beta likelihood `n_ind / (n_ind + K)`.

When off (default): 0 decisions change and 0 soft-tendency computations run.

Receipts: `opponent_soft_tendency_prior_rare_spot_seen` (occurrence counter) and `opponent_soft_tendency_prior_rare_spot_decided` (per-hand rule receipt on the outermost decision).

## Prior anchor

- **Baseline:** at 0 fast-stat observations (unread stranger), `fastGate = 0` and `shiftLogit = 0`, so every rare-spot prior equals the neutral context equilibrium/population baseline rate bit-for-bit.
- **Population weight:** fitted strictly on real human players (`is_horse IS NOT TRUE`, never on Horse play), bounded by `SOFT_TENDENCY_ALPHA_MAX = 0.42` (`<= 0.45`), and halved (`0.5x` asymmetric damping) whenever a shift moves toward the exploitable over-folding or passive side of baseline (`foldTo3Bet > baseline`, `foldToBet > baseline`, `riverCall < baseline`, `threeBet < baseline`).
- **Own record:** the opponent's own individualized observations in the rare spot smoothly take over 100% as `n_ind` grows via both conjugate Beta updating `n_ind / (n_ind + K)` (`K = 8`) and explicit prior-shift washout `8 / (n_ind + 8) -> 0`.
- **No unshown cards:** fitted and evaluated strictly on public action counts only; zero unshown hole cards and zero player identity flags are read or stored.

## Evidence

Not graded (**Evidence NOT MET**). Offline 5-fold person-clustered cross-validation on 950 real human profiles (`wm_ms < 1798783200000`, 155,253 hands) reduced out-of-fold Brier score and log-loss across all four rare stats (`threeBet`, `foldTo3Bet`, `foldToBet`, `riverCall`) at `n_ind` in `0..5` and converged to `< 0.0002` max gap from pure individualized posteriors by `n_ind = 150`. Unseen-window live shadow grading required against pre-registered `BARS.md` (`577e89e1f9e905db849abab3eacf79ec456e77f2dd9758bbef8a43cea14734bd`).

## Replay

- Replay: NOT RUN (option ships dark, default OFF, not yet graded)

## Tests

`server/src/engine/opponentRecordSoftTendencyPriorShiftsRareSpots.law.test.ts` (proves 0 flag-off diffs; 0 shift on unread stranger; continuous soft mixture without VPIP cliffs; distinct Hand-15 rare-spot priors for `85/55` maniac vs `16/12` tight regular across NLH, PLO4, PLO5, and PLO6 cash and tournaments; 100% individualized convergence for a hybrid `70% VPIP` preflop / tight-river player; asymmetric `0.5x` exploitable-side damping; zero identity or unshown-card use), `server/src/engine/opponentRecordSoftTendencyPriorShiftsRareSpotsIsFast.law.test.ts` (on under 1.5 times off, relative cost).

## Off Status

- Off status: needs a test. Built 2027-01-01; stays OFF until shadow validation and lane-lead grading pass.
