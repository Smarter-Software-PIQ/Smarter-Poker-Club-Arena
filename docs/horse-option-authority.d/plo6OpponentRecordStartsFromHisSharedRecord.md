# plo6OpponentRecordStartsFromHisSharedRecord: Authority For The Live Switch

**State: SHADOW since audit #304, 2026-12-29T14:17:47Z.** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by its register migration in this pull request. Not graded: Evidence NOT MET. This file does not switch anything on.

Built 2026-12-29 as Wave 2 of Shared Memory for six-card Omaha (`STAGE2-PLO6.md`, `PLO6-LAW-AMENDMENT.COUNTERSIGN.txt` countersigned by lead-28), wiring `HorseOpponentSharedRead.ts` (#14826) and `OpponentRecordDecision.ts` (`decisionRecordOf`, `decisionRecordPfOf`) into `HorseMind.opponentRead` for PLO6 and registering the option in `OPPONENT_RECORD_SIX_CARD_CONSUMERS` (`server/src/services/OpponentHudStore.ts`).

## Why

The six-card Omaha lifetime store (#14405), fitted six-card Omaha population rates on people only (`plo6-fit:2026-11-14..2026-12-14CT:hands=4020:people=21:foldTo3Bet=plo5:degenerate-cells-dropped=1` in `OpponentRecordConstants.json`), and the six-card record delivery road (#14844) were all merged on `main`, but `OPPONENT_RECORD_SIX_CARD_CONSUMERS` remained empty pending the lead-28 countersigned amendment of `theLifetimeStoreKeepsSixCardOmaha.law.test.ts` item 4 and a named default-OFF PLO6 reader option. As a result, `{opponentRecord}` was attached to 0% of PLO6 decisions and PLO6 Horses could not disprove the Omaha aggressor presumption from a player's shared record on Hand #1. Root cause: `docs/horse-root-causes.d/plo6-opponent-record-did-not-start-from-the-shared-record.md`.

## What It Does

With the option on (`HorseMind.opponentRead`, and listed in `OPPONENT_RECORD_SIX_CARD_CONSUMERS`):

- **Store delivery**: when this option has any non-off switch row (`on`, `shadow`, `on_shadow`, or active split trial), `OpponentHudStore` sets `sixCardRecordOn()` to true, warms the player's rows across `HUD_FAMILIES` for a PLO6 seat, and attaches `{opponentRecord}` (read against the fitted `plo6` population rates) to every PLO6 cash and tournament decision snapshot from Hand #1. The HUD packet (`opponentHudSnapshotField`) and read instants (`opponentHudReadInstantsBySeat`) remain 100% closed for PLO6, and PLO4/PLO5/NLH packets hold no PLO6 row.
- **PLO6 Omaha presumption disproof** (`presumedAggressorRead` and `neutralUnknownRead`, when `variant === 'plo6'`): replaces the 15-hand floor (`PRESUMPTION_PROOF_MIN_OPPS`) with the 0.90 Beta disproof starting from the three-level shared-record prior (`sharedPriorOf` with `SHARED_RECORD_DRIFT.pfr` = 32, reading `decisionRecordOf` via `sharedLevelFromRecord` and falling back to `decisionRecordPfOf` via `sharedLevelFromCounts`). On Hand #1 with 0 short-memory hands, a known tight PLO6 regular disproves the presumption immediately; a known aggressive PLO6 player keeps it. Non-PLO6 variants are untouched.

When off (default): `OPPONENT_RECORD_SIX_CARD_CONSUMERS` has no active switch row for this option, `{opponentRecord}` is not attached to PLO6 decisions (byte-identical `{}`), neither `decisionRecordOf` nor `decisionRecordPfOf` is read by this option, and 0 decisions change.

Receipts: `plo6_opponent_record_shared_record_seen` (occurrence counter of the option acting on a PLO6 read) and `plo6_opponent_record_shared_record_decided` (per-hand rule receipt on the outermost decision).

## Prior anchor

- **Baseline (no record)**: starts from the `presumptionEnvelopeFor` PLO6 average-Horse `pfr.mean` at `EXPLOIT_PRIOR_STRENGTH` (6 pseudo-chances), identical to the existing baseline when no shared record is loaded.
- **Population weight**: `sharedLevelFromRecord` uses the declared `OPPONENT_RECORD_CONSTANTS` fitted PLO6 population rates and strength `K` (measured on people only: `plo6-fit:2026-11-14..2026-12-14CT:hands=4020:people=21`, never fitted to the Horse field); `sharedLevelFromCounts` (for `decisionRecordPfOf` fallback) shrinks to the cell mean at `EXPLOIT_PRIOR_STRENGTH`.
- **Own record takes over with drift cap**: an opponent's own lifetime shared record updates the prior and is capped at `SHARED_RECORD_DRIFT.pfr` (32 chances, measured on people only), so his current session always overrides a stale record while a long record identifies known tight PLO6 regulars from Hand #1.
- **No unshown hole cards**: public action counts only; no unshown hole card and no player identity flag is read or stored.

## Evidence

Not graded. Law tests and relative-cost law only.

## Replay

- Replay: NOT RUN (option ships dark, default OFF, not yet graded)

## Tests

`server/src/engine/plo6OpponentRecordStartsFromHisSharedRecord.law.test.ts` (off changes 0 decisions and equals absent and non-boolean truthy; on wires `HorseOpponentSharedRead` + `decisionRecordOf` + `decisionRecordPfOf` for PLO6 from Hand #1 with no 15-hand floor; non-PLO6 variants untouched; `OPPONENT_RECORD_SIX_CARD_CONSUMERS` lists the option), `server/src/engine/plo6OpponentRecordStartsFromHisSharedRecordIsFast.law.test.ts` (on under 1.5 times off, relative cost), `server/src/services/aSixCardOmahaDecisionCarriesTheSharedRecord.law.test.ts` (pins the six-card delivery road, amendment, fitted rates, closed HUD packet and read instants, and PLO4/PLO5/NLH isolation).

## Off Status

- Off status: needs a test. Built 2026-12-29; stays OFF until shadow validation and lane-lead grading pass.
