# A New Horse Option Declares Itself In Its Own File (2026-12-10)

## Why It Broke

Every new Horse option added lines at the same spot of about ten shared registries, the `HorseDecideOpts` field, the
SecondLook census, the Phase 12/13 closure counts and the generated acted-receipts json. With squash merges only, two
option pull requests cut from one main conflicted as soon as the first landed, so options merged one or two per
window: on December 10, one day's options took four windows.

## What Changed

- `server/src/engine/horseOptions/HorseOptionDeclarations.ts` reads `server/src/engine/horseOptions/declared/*.json`
  once at load (sorted, validated; a duplicate or bad file stops the load) and every registry appends the declared
  entries after its frozen literal: ledger flag and receipts, acted receipts, release defaults, per-hand receipts,
  Omaha game scope, basis, reference rule basis and class, cost laws, shadow stage, league card and reference decision
  sources (each declaration file is hashed with them). The SecondLook census and the Phase 12/13 closure counts add
  the declared lines.
- The acted-receipts generator writes one fragment per declared option to `scripts/ops/horse-option-acted-receipts.d/`;
  the main json no longer changes when an option is added.
- The ops scripts that parse registries as text (the switch tool's release-default ON read, the blanket scoreboard,
  the shadow watch) read the declared files too, through `scripts/ops/horse-option-declarations.mjs`.
- No option is declared by this change: every registry, the acted-receipts json and every decision are unchanged
  (registry dump against origin/main: the only difference is the loader itself listed as a hashed reference source;
  flag-off check 0 differences).

## Prevention

Law: `server/src/engine/horseOptions/aNewOptionDeclaresItselfInItsOwnFile.law.test.ts` (frozen lists, two-branch
merge in both orders, generated output, identity) and `tests/a-declared-horse-option-is-read-by-every-ops-reader.law.test.ts`. CLAUDE.md
10.89 makes the declared path the only way to add an option.
