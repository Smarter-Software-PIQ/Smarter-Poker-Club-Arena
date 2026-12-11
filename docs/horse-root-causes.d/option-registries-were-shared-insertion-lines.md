---
group: Process Defects Found On The Way
options: []
kind: process
guards:
  [
    server/src/engine/horseOptions/aNewOptionDeclaresItselfInItsOwnFile.law.test.ts,
    tests/a-declared-horse-option-is-read-by-every-ops-reader.law.test.ts,
  ]
---

### Option registries were shared insertion lines, so option pull requests conflicted with each other

- Symptom: on 2026-12-10 one day's Horse options needed four merge windows. Each option pull request (for example #13012, #13120) added lines at the same spot of about ten shared registries (`HORSE_DATA_LEDGER` flag and receipts, `OPTION_SWITCH_RELEASE_DEFAULT_OFF`, `HAND_OPTION_RULE_RECEIPTS` and `HAND_OPTION_RECEIPT_OPTIONS`, `OMAHA_OPTION_GAME_SCOPE_OPTIONS`, `OMAHA_OPTION_BASIS` and `OMAHA_REFERENCE_RULE_BASIS`, `OMAHA_OPTION_CLASSES`, `OPTION_COST_LAWS`, `OPTION_SHADOW_STAGE`, `LEAGUE_MATCHUPS`, `HORSE_REFERENCE_DECISION_SOURCE_REASONS`), plus the `HorseDecideOpts` field, the `SecondLookIsNotLive` census, the Phase 12/13 closure counts and the generated `scripts/ops/horse-option-acted-receipts.json`. The repository squash-merges only, so the second of two option pull requests cut from the same main conflicted once the first landed and had to be rebased and re-queued: one or two option merges per window.
- Why: every registry was a hand-written literal that a new option extended at its end (or beside its family), and every count was a number a new option bumped. Any committed index or generated list would be a shared line too. The conflicts were structural, not carelessness.
- Guard: a new option declares itself in its own file, `server/src/engine/horseOptions/declared/<option>.json` (README there), read once at load by `HorseOptionDeclarations.ts`, sorted and validated, a duplicate stopping the load. Every registry is its existing literal followed by the declared entries; the census and closure counts add the declared lines; the acted receipts get one generated fragment per option (`scripts/ops/horse-option-acted-receipts.d/`); the `HorseDecideOpts` field is a module augmentation in `declared/<option>.opts.ts`. The literals are frozen (`legacyRegistryNames.json`) and `server/src/engine/horseOptions/aNewOptionDeclaresItselfInItsOwnFile.law.test.ts` fails when anyone adds to them, proves two declared options merge cleanly in both orders (and that the same two written the old way conflict), that the generated output matches the declarations, and that the path adds exactly the declared entries. The ops text readers read the declared files too (`scripts/ops/horse-option-declarations.mjs`; `tests/a-declared-horse-option-is-read-by-every-ops-reader.law.test.ts`).
- Gaps: the existing entries are still in the shared literals (moving them is PR 2, after the text readers that parse them are rewritten); an option whose shadow stage needs an `eligible` function, or whose switch needs an `OVERRIDES` scope or an off-only hold, still edits that source map; `HandOptionReceiptOption` widened to `string` because declared names are data. A migration still comes from `scripts/new-migration.mjs` (its own file, no conflict).
