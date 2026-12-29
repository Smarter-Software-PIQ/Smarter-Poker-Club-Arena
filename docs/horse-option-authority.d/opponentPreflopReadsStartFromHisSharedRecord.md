# opponentPreflopReadsStartFromHisSharedRecord: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-29 as the Shared Memory Hand-1 consumer for the remaining preflop sample gates in `HorseMind.ts`, wiring `HorseOpponentSharedRead.ts` (#14826) and `OpponentRecordDecision.ts` (`decisionRecordOf`, `decisionRecordPfOf`) into `HorseMind.foldTo3BetOf` and `HorseMind.bandFor` via `server/src/engine/HorseOpponentPreflopSharedReads.ts`, and registering the option in `OPPONENT_RECORD_CONSUMERS` (`server/src/services/OpponentHudStore.ts`).

## Why

After `opponentSampleGatesStartFromHisSharedRecord` (#14960) and `plo6OpponentRecordStartsFromHisSharedRecord` (#14995) bridged the Hold'em maniac sample gate and the Omaha/PLO6 presumption disproof, three preflop opponent-stat sample gates in `HorseMind.ts` still gated Hand-1 adaptation behind raw per-Horse or decayed short-memory minimums:

1. `HorseMind.foldTo3BetOf` (`s.f3bOpps >= 8` on the deciding Horse's own `readStats`, called by Hold'em and Omaha preflop 3-bet spots at `HorseLogic.ts` lines 12831 and 39334): returned `null` on Hand #1 even against a 200-hand opponent with 40+ faced 3-bets in `{opponentRecord}` (`SHARED_RECORD_DRIFT.foldTo3Bet = 32` had 0 consumers).
2. `OMAHA_MANIAC_RERAISE_MIN_OPPS = 12` (`read.stats.threeBet.n >= 12` in `HorseMind.bandFor` under `omahaManiacReRaiseWidthMeasured`): ignored an Omaha maniac's measured 3-bet rate on Hand #1 whenever the worker's decayed `threeBet.n` was under 12, pricing his 3-bet/4-bet at his full opening width.
3. `HorseMind.bandFor` thin-view (`s.hands >= 8` / `omahaExact.hands >= 8`): left VPIP/PFR band adjustments silent on Hand #1 when the worker's own row held under 8 hands (and `holdemThinViewBandReadsThePlatformRecord` was off or the game was Omaha PLO4/PLO5/PLO6).

Root cause: `docs/horse-root-causes.d/opponent-preflop-reads-did-not-start-from-the-shared-record.md`.

## What It Does

With the option on (`HorseMind.foldTo3BetOf` and `HorseMind.bandFor`, and listed in `OPPONENT_RECORD_CONSUMERS`):

- **Store delivery**: when this option has any non-off switch row (`on`, `shadow`, `on_shadow`, or active split trial), `OpponentHudStore` sets `recordOn()` to true and attaches `{opponentRecord}` to every PLO4, PLO5, and NLH (cash and tournament) decision snapshot from Hand #1 (PLO6 `{opponentRecord}` delivery remains gated exclusively by `OPPONENT_RECORD_SIX_CARD_CONSUMERS`).
- **`foldTo3BetOf` bridge** (`sharedFoldTo3BetRead`): when the deciding Horse's own `s.f3bOpps < 8`, reads `{opponentRecord}.foldTo3Bet` through `HorseOpponentSharedRead.sharedRateRead` (`SHARED_RECORD_DRIFT.foldTo3Bet = 32`) combined with session `f3bFolds / f3bOpps`, answering once combined `sessionChances + sharedChances >= 8` (and returning `null` for an unread stranger).
- **`OMAHA_MANIAC_RERAISE_MIN_OPPS` (`12`) bridge** (`sharedOmahaManiacReRaiseWidth`): when `omahaManiacReRaiseWidthMeasured` is on and `read.stats.threeBet.n < 12`, reads `{opponentRecord}.threeBet` (falling back to `pf.reRaises / pf.faced`) with `SHARED_RECORD_DRIFT.threeBet = 32` + session `threeBet`, narrowing to his measured re-raise width once combined chances `>= 12`.
- **`bandFor` thin-view VPIP/PFR bridge** (`sharedThinViewBandDelta`): reached only when both `omahaExact.hands < 8` and `s.hands < 8` and `holdemThinViewBandReadsThePlatformRecord` is not active (strictly one owner per read); applies the exact `bandFor` `lo` shift when shared chances `>= 8`, respecting `omahaEnv` thresholds in PLO4/PLO5/PLO6 and Hold'em thresholds in NLH.

When off (default): 0 decisions change and neither `decisionRecordOf` nor `decisionRecordPfOf` is read by these preflop gates.

Receipts: `opponent_preflop_reads_shared_record_seen` (occurrence counter) and `opponent_preflop_reads_shared_record_decided` (per-hand rule receipt on the outermost decision).

## Prior anchor

- **Baseline (no record)**: every bridged read starts from the cell equilibrium/population rate (`exploitEnvelopeFor(scope, variant)` `foldTo3Bet.mean`, `threeBet.mean`, `pfr.mean`, `vpip.mean`) at `EXPLOIT_PRIOR_STRENGTH` (6 pseudo-chances), and returns `null` / `0` shift when combined chances are below the gate's evidence minimum (`8`, `12`, `8`), identical to baseline for an unread stranger.
- **Population weight**: `sharedLevelFromRecord` uses the declared `OPPONENT_RECORD_CONSTANTS` people-only population rates and strength `K` (never fitted to the Horse field); `sharedLevelFromCounts` (`decisionRecordPfOf` fallback) shrinks to the cell mean at `EXPLOIT_PRIOR_STRENGTH`.
- **Own record takes over with drift cap**: an opponent's own lifetime shared record updates the prior and is capped at `SHARED_RECORD_DRIFT` (32 chances, measured on people only), while an own session/worker row that reaches its floor (`s.f3bOpps >= 8`, `threeBet.n >= 12`, `hands >= 8`) owns the read directly.
- **No unshown hole cards**: public action counts only; no unshown hole card and no player identity flag is read or stored.

## Evidence

Not graded. Law tests and relative-cost law only.

## Replay

- Replay: NOT RUN (option ships dark, default OFF, not yet graded)

## Tests

`server/src/engine/opponentPreflopReadsStartFromHisSharedRecord.law.test.ts` (off changes 0 decisions and equals absent and non-boolean truthy; on bridges `foldTo3BetOf`, `OMAHA_MANIAC_RERAISE_MIN_OPPS = 12`, and `bandFor` thin-view from real `applyRecordHand -> opponentRecordRead -> installDecisionRecord` packets and `decisionRecordPfOf` fallback on Hand #1 across NLH, PLO4, PLO5, and PLO6 while keeping one-owner-per-read when own rows meet their floors or `holdemThinViewBandReadsThePlatformRecord` is on, and leaving unread strangers neutral), `server/src/engine/opponentPreflopReadsStartFromHisSharedRecordIsFast.law.test.ts` (on under 1.5 times off, relative cost).

## Off Status

- Off status: needs a test. Built 2026-12-29; stays OFF until shadow validation and lane-lead grading pass.
