# Acted-receipts fragments of the declared Horse options

Generated, never edited by hand: `npx tsx scripts/gen-horse-option-acted-receipts.ts` (from `server/`) writes one
`<option>.json` here for each option declared in `server/src/engine/horseOptions/declared/` that takes `shadow` or
`on_shadow`. The live shadow watch reads `../horse-option-acted-receipts.json` plus every fragment
(`scripts/ops/horse-option-declarations.mjs`, `readActedReceiptsTable`). One file per option, so two option pull
requests never edit the same json (docs/horse-root-causes.d/option-registries-were-shared-insertion-lines.md).
