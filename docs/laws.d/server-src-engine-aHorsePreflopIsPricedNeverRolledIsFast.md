# server/src/engine/aHorsePreflopIsPricedNeverRolledIsFast.law.test.ts

`horsePreflopIsPricedNeverRolled` keeps the paired relative decision cost on the recorded people-present preflop decisions within `ratio <= 2` (telemetry off and on) via `src/testing/relativeCost.ts`. Measured until both sides have settled; not settled fails, and the option-off decisions made twice more on the option's side must fail it. The limit was 4 until 2026-12-25; the code of that day settled at 3.0 to 3.2 (an unread PLO price in every Omaha frame) and does not meet 2.
