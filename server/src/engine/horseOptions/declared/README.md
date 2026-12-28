# Declared Horse options: one file per option

A NEW Horse option declares itself here, in its own file, and touches no shared registry. The loader
(`../HorseOptionDeclarations.ts`) reads this directory once at module load, sorts it, validates every file and
appends each option to every registry it names, after the frozen existing entries. Two option pull requests cut from
the same main therefore merge cleanly in either order (the repository squash-merges only). Why:
`docs/horse-root-causes.d/option-registries-were-shared-insertion-lines.md`.

The existing lists are FROZEN (`../legacyRegistryNames.json`): `aNewOptionDeclaresItselfInItsOwnFile.law.test.ts`
fails when anyone adds an option, receipt, matchup, source or `HorseDecideOpts` field to an old list.

## Files an option pull request adds (and nothing else in the registry layer)

| File                                                            | What                                                                                                         |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `server/src/engine/horseOptions/declared/<option>.json`         | the declaration (below)                                                                                      |
| `server/src/engine/horseOptions/declared/<option>.opts.ts`      | the `HorseDecideOpts` field, by module augmentation (below)                                                  |
| `scripts/ops/horse-option-acted-receipts.d/<option>.json`       | GENERATED: `npx tsx scripts/gen-horse-option-acted-receipts.ts` (from `server/`)                             |
| `supabase/migrations/<version>_horse_option_register_<...>.sql` | GENERATED: `npx tsx scripts/gen-horse-option-switch-sql.ts --register` (it uses `scripts/new-migration.mjs`) |
| the option's own code, laws, docs                               | as before                                                                                                    |

## The declaration (`horse-option-declaration/v1`)

```json
{
  "schema": "horse-option-declaration/v1",
  "name": "omahaExampleIsPriced",
  "releaseDefault": "off",
  "ledger": {
    "note": "what it does, where, default off (read === true), which games are untouched; at least 24 characters",
    "since": "V94",
    "receipts": [
      {
        "key": "omaha_example_priced_changed",
        "consumer": "HorseLogic omahaFacingBetEvRule (omahaExampleIsPriced)",
        "note": "the example price changed the facing-bet verdict (omahaExampleIsPriced)",
        "since": "V94"
      }
    ]
  },
  "handReceipts": { "ruleReceipts": ["omaha_example_priced_changed"] },
  "omahaGameScope": true,
  "omahaBasis": "FACING_BET_EV",
  "omahaReferenceRuleBasis": { "omaha_example_priced_changed": "FACING_BET_EV" },
  "omahaClass": {
    "cls": "priced",
    "note": "inside omahaFacingBetEv on the PLO4/PLO5 cash turn ... (default OFF)"
  },
  "costLaw": "engine/anOmahaExampleIsPricedIsFast.law.test.ts",
  "shadowStage": { "games": [4, 5], "streets": ["turn"], "companions": ["omahaFacingBetEv"] },
  "actedReceipts": { "prefixes": ["omaha_example_priced_"] },
  "league": [
    {
      "name": "{variant}_omaha_example_is_priced",
      "variants": ["plo4", "plo5"],
      "pairs": 6000,
      "productionStyles": true,
      "a": { "omahaFacingBetEv": true, "omahaExampleIsPriced": true },
      "b": { "omahaFacingBetEv": true }
    }
  ],
  "referenceDecisionSources": {
    "src/engine/HorseOmahaExamplePriced.ts": "the default-off example price (lane, date, omahaExampleIsPriced): what it decides"
  },
  "secondLookIsNotLive": {
    "assigns": {
      "exampleAnswer": [
        1,
        "records telemetry-only omahaExampleIsPriced counterfactual metadata; never alters the call"
      ]
    }
  }
}
```

Every field but `schema`, `name`, `releaseDefault` and `ledger` is optional; give the ones the option needs, exactly
as the old registry entry would have said:

- `releaseDefault`: `off` (a new option is always off), `on` or `code` (`HorseOptionSwitch.ts` lists).
- `ledger`: the flag row (`note`, `since`, optional `consumer`, default `HorseLogic.decide`) and its receipt rows
  (`HorseDataLedger.ts`). Each receipt's `consumer` must name the option: that is how its acted receipts are found.
- `handReceipts`: the option records its changes per hand (`HAND_OPTION_RECEIPT_OPTIONS`); `ruleReceipts` (at least one) map to it
  (`HAND_OPTION_RULE_RECEIPTS`).
- `omahaGameScope`: `true` puts it in `OMAHA_OPTION_GAME_SCOPE_OPTIONS`.
- `omahaBasis` / `omahaReferenceRuleBasis`: a named basis of `HorseOmahaRuleBasis.ts` (`FACING_BET_EV`,
  `BOMB_POT_CONTENDERS`, `PRESUMPTION_MEASURED`, `REALISED_CALL`, `CARD_IMPACT`, `PRICED_RAISE`, `BET_EV`, `MATH_CORE`,
  `PREFLOP_PRICED`, `RERAISED_POT_PRICED`) or a basis object (`{"kind": "priced", "range", "equity", "realization",
"price"}`, `{"kind": "exempt", "exemption", "why"}`, `{"kind": "blanket"|"partly", "neutralisedBy", "what"}`).
- `omahaClass`: `OMAHA_OPTION_CLASSES` (`priced`, `categorical`, `open`, `outside`).
- `costLaw`: `OPTION_COST_LAWS`, the law (relative to `server/src`) that proves its cost.
- `shadowStage`: `OPTION_SHADOW_STAGE` (games `4`, `5`, `plo5_bomb_pot`, `nlh_cash`, `nlh_lightning`,
  `nlh_tournament`; streets; companions). An entry that needs an `eligible` function is not declarable yet: see
  PLAN-PR2 in the lane folder and ask the lead.
- `actedReceipts`: `OPTION_ACTED_RECEIPTS_DECLARED` (`prefixes` and `unlessOn`, or `none` with a reason).
- `league`: `LEAGUE_MATCHUPS` entries; `variants` with `{variant}` in the name expands to one matchup per variant.
- `referenceDecisionSources`: `HORSE_REFERENCE_DECISION_SOURCE_REASONS` (hashed into every phase digest; the
  declaration file itself is hashed too). A file named here is not counted in the Phase 12/13 closure totals.
- `secondLookIsNotLive`: the census additions of `SecondLookIsNotLive.test.ts` (`calls`, `methods`, `assigns`,
  `outside`: `[count, reason]`), added to the frozen counts.

An ADDITION to an existing (legacy) option, e.g. a new receipt, is `<option>.<slug>.json` with `"kind": "amendment"`:
it may carry `ledger.receipts`, `handReceipts`, `omahaReferenceRuleBasis`, `league`, `referenceDecisionSources` and
`secondLookIsNotLive`, never the option's own switch, scope, class, basis, stage or acted receipts. It may carry
`costLaw` only to ADD a cost law to a legacy option that has none (a legacy option that leaves off-only must prove its
decision cost, and the legacy `OPTION_COST_LAWS` list is frozen): the engine refuses to load an amendment `costLaw`
for an option that already has a cost law or an exemption, or two of them for one option. It never replaces or
removes one.

## The `HorseDecideOpts` field

```ts
// server/src/engine/horseOptions/declared/omahaExampleIsPriced.opts.ts
export {};
declare module '../../HorseLogic.js' {
  interface HorseDecideOpts {
    /** omahaExampleIsPriced (default off): what it does */
    omahaExampleIsPriced?: boolean;
  }
}
```

## Checks

`npx vitest run src/engine/horseOptions` (from `server/`) runs the declaration laws; the generators' `--check`
modes say whether the generated files are current. A bad or duplicate declaration stops the engine at load with every
problem named: it never runs on half a registry.
