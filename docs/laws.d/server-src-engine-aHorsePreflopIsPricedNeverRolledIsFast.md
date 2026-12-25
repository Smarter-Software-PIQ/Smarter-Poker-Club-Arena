# server/src/engine/aHorsePreflopIsPricedNeverRolledIsFast.law.test.ts

`horsePreflopIsPricedNeverRolled` keeps the paired relative decision cost on the recorded people-present preflop decisions within `ratio <= 4` (telemetry off and on) via `src/testing/relativeCost.ts`. Measured until both sides have settled; not settled fails, and the option-off decisions made twice more on the option's side must fail it.
