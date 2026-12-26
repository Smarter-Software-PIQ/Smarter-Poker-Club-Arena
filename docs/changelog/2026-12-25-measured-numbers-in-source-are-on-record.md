# Measured numbers typed into engine source are on record

A rate typed into a `.ts` file as a constant had no record of when it was
measured or whose play it holds, so the horse option switch tool could not refuse
an option that reads a refuted one. Every such number a Horse decision reaches
now has a record in `docs/horse-inline-measured-numbers.d`, and a law fails when a
new one has none.

Two fold-rate priors in `HorseMind.ts` are recorded as refuted against people, so
the switch tool refuses `readShrinkResponse` and `readScopedShrink`. No engine
source, switch or Horse decision changes.
