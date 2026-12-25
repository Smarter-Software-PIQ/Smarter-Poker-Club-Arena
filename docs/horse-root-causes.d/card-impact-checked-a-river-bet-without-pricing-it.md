---
group: Card Impact Overrules The First Price
options: [omahaCardImpactRiverBetIsPriced]
guards: [aOmahaCardImpactRiverBetIsPriced.law.test.ts]
---

### omahaCardImpactRiverBetIsPriced

- Symptom: in PLO4/PLO5 cash the card-impact rule checked the engine's river bet in 4 of 30 measured overrules (Dec 8-12, audit evoverride20) by a categorical branch; in 3 of them card impact's own EV put the bet about 20 bb above the check.
- Why and how: card impact priced every candidate, but a river bet that is not a value bet was not one of the candidates: it was replaced by the check or a value bet "whatever its modelled fold equity", with no margin and no comparison to its own price.
- Fix: omahaCardImpactRiverBetIsPriced (default OFF): in cash, that bet is a candidate priced by card impact's own EV (fold, call, raise); it stands when worth at least every candidate, and is replaced exactly as before otherwise.
- Guard: aOmahaCardImpactRiverBetIsPriced.law.test.ts, aOmahaCardImpactRiverBetIsPricedIsFast.law.test.ts.
- Gap (open): card impact's showdown share and the brain's equity disagree where this branch fires (0.41-0.45 against 0.18-0.38); measured on Dec 8-12 known-card nodes neither is better calibrated (Brier difference -0.0052, SE 0.0047, n 680), and both miss in opposite directions where they disagree most.
