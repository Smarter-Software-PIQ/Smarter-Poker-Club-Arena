# opponentSampleGatesStartFromHisSharedRecord: Authority For The Live Switch

**State: SHADOW since audit #303, 2026-12-29T01:25:32Z.** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-28 as the Shared Memory Hand-1 Consumer for the sample gates (`DECL-USE-ii.md`, `WIRES.md`), wiring `HorseOpponentSharedRead.ts` (#14826) and `OpponentRecordDecision.ts` (`decisionRecordOf`, `decisionRecordPfOf`) into `HorseMind.opponentRead` and registering the option in `OPPONENT_RECORD_CONSUMERS` (`server/src/services/OpponentHudStore.ts`).

## Why

The shared opponent record store (#14821, #14844), backfill (#14855), verification (#14846, #14854, #14857, #14860), and pure three-level arithmetic `HorseOpponentSharedRead.ts` (#14826) were all merged on `main`, but `OPPONENT_RECORD_CONSUMERS` held only two retired NOT-MET options. As a result, `{opponentRecord}` was attached to 0% of live decisions, `decisionRecordOf()` and `decisionRecordPfOf()` returned `undefined` on every live hand, and `HorseOpponentSharedRead.ts` had 0 production callers. Meanwhile, the Hold'em maniac sample gate (15 decayed hands, 8 re-raise chances) and the Omaha presumption disproof (15 decayed hands) ignored the player's lifetime shared record on Hand #1. Root cause: `docs/horse-root-causes.d/opponent-sample-gates-did-not-start-from-the-shared-record.md`.

## What It Does

With the option on (`HorseMind.opponentRead`, and listed in `OPPONENT_RECORD_CONSUMERS`):

- **Store delivery**: when this option has any non-off switch row (`on`, `shadow`, `on_shadow`, or active split trial), `OpponentHudStore` sets `recordOn()` to true, warms every family of every seated player, and attaches `{opponentRecord}` to every PLO4, PLO5, and NLH (cash and tournament) decision snapshot from Hand #1.
- **Hold'em maniac sample gate** (where `holdemManiacSampleGate` is on): calls `HorseOpponentExploit.withManiacPosteriorGate`, replacing the two raw floors (15 decayed hands, 8 decayed re-raise chances) with the three-level shared-record posterior (`HorseOpponentSharedRead.sharedRateRead` + `sharedRateBeyond` at the same lines and 0.90 credibility): people's cell rate -> his shared platform record (`decisionRecordOf` via `sharedLevelFromRecord`, falling back to `decisionRecordPfOf` via `sharedLevelFromCounts`, drift-capped at `SHARED_RECORD_DRIFT` = 32 chances) -> this session's counters. On Hand #1 with 0 short-memory hands, a player whose shared record clears 0.90 is read immediately; a regular with a tight shared record is protected against early-session variance.
- **Omaha presumption disproof** (`presumedAggressorRead` and `neutralUnknownRead`): replaces the 15-hand floor (`PRESUMPTION_PROOF_MIN_OPPS`) with the same 0.90 Beta disproof starting from the three-level shared-record prior (`sharedPriorOf` with `SHARED_RECORD_DRIFT.pfr` = 32). On Hand #1, a known tight regular disproves the presumption immediately; a known aggressive player keeps it.

When off (default): `OPPONENT_RECORD_CONSUMERS` has no active switch row for this option, neither `decisionRecordOf` nor `decisionRecordPfOf` is read by the sample gates, and 0 decisions change.

Receipts: `opponent_sample_gate_shared_record_seen` (occurrence counter of the option acting on a read) and `opponent_sample_gate_shared_record_decided` (per-hand rule receipt on the outermost decision).

## Prior anchor

- **Baseline (no record)**: every gate starts from the equilibrium / cell population rate (`envelope.pfr.mean`, `envelope.threeBet.mean`, or `presumptionEnvelopeFor`'s average Horse `pfr.mean`) at `EXPLOIT_PRIOR_STRENGTH` (6 pseudo-chances), identical to the existing baseline when no shared record is loaded.
- **Population weight**: `sharedLevelFromRecord` uses the declared `OPPONENT_RECORD_CONSTANTS` population rate and strength `K` (measured on people only, never fitted to the Horse field); `sharedLevelFromCounts` (for `decisionRecordPfOf` fallback) shrinks to the cell mean at `EXPLOIT_PRIOR_STRENGTH`.
- **Own record takes over with drift cap**: an opponent's own lifetime shared record updates the prior and is capped at `SHARED_RECORD_DRIFT` (32 chances, measured on people only in `shm28/shm-read/proof-K.tsv`), so his current session always overrides a stale record while a long record protects regulars and identifies known maniacs from Hand #1.
- **No unshown hole cards**: public action counts only; no unshown hole card and no player identity flag is read or stored.

## Evidence

Not graded. Law tests and relative-cost law only.

## Replay

- Replay: NOT RUN (option ships dark, default OFF, not yet graded)

## Tests

`server/src/engine/opponentSampleGatesStartFromHisSharedRecord.law.test.ts` (off changes 0 decisions and equals absent and non-boolean truthy; on wires `HorseOpponentSharedRead` + `decisionRecordOf` + `decisionRecordPfOf` from Hand #1 with no hand-count floor for both Hold'em and Omaha; real `applyRecordHand -> opponentRecordRead -> installDecisionRecord -> HorseMind.opponentRead` end-to-end; `OPPONENT_RECORD_CONSUMERS` attaches `{opponentRecord}` when active and nothing when off; tight regular is protected; known maniac is read on Hand #1), `server/src/engine/opponentSampleGatesStartFromHisSharedRecordIsFast.law.test.ts` (on under 1.5 times off, relative cost).

## Off Status

- Off status: needs a test. Built 2026-12-28; stays OFF until shadow validation and lane-lead grading pass.
