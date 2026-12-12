# The option preflight runs the per-hand receipt law and the scripts type-check

`scripts/ops/horse-option-preflight.sh` passed 20 of 20 on #13224, and hosted CI then failed it twice: the law
`server/src/engine/aLaneOptionNamesItsChangesPerHand.law.test.ts` (an ON-capable option records a per-hand rule
receipt) was not among the preflight's option laws, and the preflight type-checked `tsconfig.json` but not
`tsconfig.scripts.json`, which misses a declared option's `HorseDecideOpts` augmentation unless it includes
`src/engine/horseOptions/declared/*.opts.ts`. The preflight now runs both. Run on #13224's first pushed head
(4a2e87d0275) it reports both failures (FAIL scripts type-check: 2 x TS2339; FAIL targeted server laws:
aLaneOptionNamesItsChangesPerHand), the two CI failures that head met.
