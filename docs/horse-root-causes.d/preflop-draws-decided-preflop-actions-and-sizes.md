---
group: Coin Flips In Every Game
options: [horsePreflopIsPricedNeverRolled]
guards:
  [aHorsePreflopIsPricedNeverRolled.law.test.ts, aHorsePreflopIsPricedNeverRolledIsFast.law.test.ts]
---

### horsePreflopIsPricedNeverRolled (lane lead-20, nocoin3)

- Symptom: two runs of the same preflop node with a person present gave a different action (205 nodes on Dec 10, 20 seeds) or a different size (206); Hold'em cash opens were jittered 3.5-4.5 bb carrying no hand information; tournament Horses used several open sizes from one seat group.
- Why and how: every preflop size (open, 3-bet, 4-bet, the PLO pot shade, the tournament min-raise share) was a draw from a band, the bluff / squeeze / trap / limp mixes and the Nash chart's mixed cells were rolls, the V38 call band a coin, the strength carried a jitter. The earlier replacement (preflopDecisionIsDeterministic) played band centres and unpriced shares, including an unpriced PLO5 3-bet share.
- Fix: default-off option; sizes by range EV over the size function's own band (measured fold shares and realised net, each player once, cells over 30% refused; ties: the smallest tied size, never by the cards), mixes by the EV of each branch on the Horse's cards against the measured range, chart cells by chip EV, the owner's out-of-position / early caps kept.
- Guard: aHorsePreflopIsPricedNeverRolled.law.test.ts (one answer on every seed, no refused draw, size independent of the cards), aHorsePreflopIsPricedNeverRolledIsFast.law.test.ts.
- Gap (open): tournament chart cells are priced on chips (no prize-money adjustment); the grade on hands from Dec 14 is owed.
