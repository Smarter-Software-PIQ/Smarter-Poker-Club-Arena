# holdemPricedAllInAnswerStandsOverUnpricedRules: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261224152534_horse_option_register_priced_answer_stands_and_premium_postf`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/nlh28/BARS-FENCE.md`, sha256 `9785dcf37a67a7940b9d397f9ed7b714aa35006993a348d59eef280060e1f0c2`). Nothing here claims MET.

Built 2026-12-24 by lane lead-25 worker nlh28 from the live watch of `holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole` on its first night on (lane record `watch28`, lead-25 state 09:30). Root cause: `docs/horse-root-causes.d/a-rule-with-no-price-changed-a-priced-all-in-answer.md`.

## What It Does

No Limit Hold'em tournaments, preflop. Two fixed rules have no price and run after the priced all-in answers:

- the premium rule (`holdem_premium_aggression`: QQ+ and AK are never played passively; a dominated offsuit hand folds to a big re-raise);
- the deep-shove rule (`tournament_shove_discipline`: an all-in deeper than its line by seat becomes a raise, in its cover-only form a raise to the deepest stack behind).

With the option on:

- where the decision handed to the premium rule is the all-in call price's own verdict (the call or the fold of `holdemTournamentAllInCallIsPriced`, with or without a knockout head in it) and the rule would make it anything else, the priced answer stands (`HorseLogic.holdemPricedAllInAnswerStands`);
- where the decision handed to the deep-shove step is the first-in all-in the knockout-head option priced with the heads behind, the all-in stands (`HorseLogic.holdemPricedOpenJamStands`);
- the commit door (`ServerTableEngineTurns`) does not hand such a decision to those two rules a second time. It reads the decision's own per-hand receipt of this option (`holdemPricedAnswerStoodAtTheDecision`).

It adds no price and takes no decision of its own: every action it leaves is one a priced option already gave. Not fenced, by design: the owner's floor (a 20 bb+ stack calls an all-in under 3 bb; a crumbs call) still overrides a priced fold; the prize arbiter keeps its own lock (`holdemAllInCallReversal`); an all-in a chart made with no head price is still the deep-shove rule's. Cash games and every postflop decision pass through. No identity, no random draw. Off: identical.

## Prior anchor

- Baseline: the decision with the option off, kept wherever neither receipt fires.
- Population weight: none. The option reads no table and no record.
- Own record: none read.
- No unshown cards: the option reads the priced verdict of the same decision and the action the rule proposes; nothing else.

## Evidence

Not graded. How often it would have acted, from the production decision records (recorded decisions only; lane record `nlh28/out/overrides.txt`):

- Dec 24 12:24 AM to 9:00 AM Chicago (the knockout-head option on): of 835 decisions that option changed and 2,206 the all-in call price changed, the premium rule changed a priced call into a fold 4 times and into a raise 3 times; the deep-shove rule changed a priced first-in all-in into a cover-only raise 4 times (85% to 98% of the stack).
- Dec 23 (the all-in call price alone, 9,261 changed decisions): the premium rule changed a priced call into a raise 15 times.
- The owner's floor overrode a priced fold 9 times in the same hours (not fenced). The prize arbiter overrode a priced call 6 times (it has a price and its own lock; not fenced).

Not proven: that the priced answer earns more than the rule's on these decisions. The sample is 26 decisions; the grade prices both actions on the same decisions on a longer window.

- Off status: booked 2027-01-01. nlh28/fence/RUN-GRADE.sh (bars nlh28/BARS-FENCE.md): one build, one grade, on hands dealt from 2026-12-25; seven full days and 30 recorded decisions needed, else a later day.

## Replay

- Replay: NOT RUN (the lane's one grade replays the recorded decisions of its window through the pinned build)

## Tests

`server/src/engine/aPricedAllInAnswerStandsOverUnpricedRules.law.test.ts`.
