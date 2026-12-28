# A credible opponent read is not withheld on a hand count, and the price that read the player keeps its call (two options, default OFF, not graded) (2026-12-27)

PLO lead-28 worker gate28, on the owner's complaint of Dec 27 ("I moved all in every hand and the Horse never adjusted"). Both options ship dark: no Horse decision changes until each passes its test.

## What was found

- The Hold'em maniac gate asks 15 hands AND a 0.90 statistical test. In the owner's 20-hand match the test was met before hand 9; the 15-hand count was never met (hands fade with a half-life of 30, so 18 hands count as 14.8). The count only made a met test wait.
- The same shape in Omaha: the "every opponent raises wide until proven otherwise" presumption can be disproved only after 15 hands, although the disproof is itself a 0.90 test.
- Heads-up Omaha: a wide raiser is read only when he raises credibly more than the widest Horse, which heads-up is 50% (PLO4), 56% (PLO5) and 59% (PLO6) of ALL hands. A player raising 70% of hands is read at hand 33 in PLO4 and never in PLO5 or PLO6.
- Where the read did engage, the price made on it (call) was folded again by the all-in call price, which runs later and reads nothing about the player.

## What changed

- New option `opponentReadIsNotWithheldOnAHandCount`, default OFF: the gate's own 0.90 test decides without the two counts; the re-raise route gets the same kind of test; the Omaha presumption is disproved by its test from the first hand; heads-up PLO4/PLO5/PLO6 raises per hand engage over the lower of today's edge and one half of all hands. No fitted number.
- New option `holdemTournamentAllInPriceKeepsTheOpponentReadCall`, default OFF: preflop in no-limit hold'em tournaments the all-in call price may not fold again the call priced on the raiser's own measured width.
- Always on, deciding nothing: two live counters (`opponent_read_credible_but_withheld_seen`, `opponent_read_price_changed_by_later_rule_seen`), the record of the order of prices (`server/src/engine/HorseStepOrder.ts`) and the census of counts in front of reads (`docs/horse-opponent-read-floors.json`), each with its law.

## What does not change

With both options off every decision is as before (the two counters only count).
