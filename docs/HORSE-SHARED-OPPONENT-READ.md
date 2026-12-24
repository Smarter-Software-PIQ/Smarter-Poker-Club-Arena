# The shared opponent read

One declared way for any Horse decision to ask what the platform knows about an opponent's statistic now.

## 1. What to call

```ts
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
const read = decisionOpponentKnowledge(opponentUserId, 'omaha.cash.threeBet', { prior, atMs, own });
// read: { p, se, n, tier, held, switching } or null (statistic not declared: keep the old behaviour)
```

- `prior`: the population rate of the statistic for this game, format and stake.
- `own`: `[chances, hits]` from the deciding Horse's own view, optional; used only where it holds more than the platform.
- `platform`: `[chances, hits]` of the platform's shared row of THIS game and format, optional. The lifetime profile is
  kept per card family (Hold'em mixes cash and tournaments; no PLO6), so a consumer whose statistic must come from this
  game and format hands in that row: it is then the lifetime tier in place of the packet's, and `lifetimeLayer` is `row`.
- `p` is the estimate, `se` its standard error: price with `p`, and widen a threshold by `se` instead of a hand-count step.
- A consumer is a default-OFF option. It declares itself in `server/src/engine/opponentKnowledge/consumers.d/<option>.json`
  and may not call a thin `HorseMind` accessor of the same statistic kind (law).

## 2. The declared statistics and strengths

`OPPONENT_KNOWLEDGE_STATS` in `OpponentKnowledge.ts`: `<holdem|omaha>.<cash|tournament>.<kind>` (Omaha: cash only so
far). `k` = chances at which his lifetime rate weighs the same as the population; `k2` = chances in this session at
which the session weighs the same as everything before. Measured on people's public actions in every hand with a person
dealt in, Nov 22 to Dec 21 2026, one step ahead; each row's `basis` says its sample and which strengths were set rather
than fitted (`kr` is set equal to `k2` everywhere). A new statistic is added with its measurement and a test that plays
hands and checks what it counts.

| kind               | what is counted (lifetime profile key)                        | lifetime layer in the packet        |
| ------------------ | ------------------------------------------------------------- | ----------------------------------- |
| `vpip`             | `pf.vpip`                                                     | raw preflop, blended after the flop |
| `preflopRaise`     | `pf.pfr`                                                      | raw preflop, blended after the flop |
| `threeBet`         | `pf.3bet`                                                     | raw preflop, blended after the flop |
| `foldToBet`        | fold to a street's first bet (`<s>.fb.*`), all sizes          | raw, and the current session apart  |
| `raiseVsSmallBet`  | raise of a first bet under 0.4 pot (`<s>.rBet.s`)             | blended                             |
| `betWhenCheckedTo` | first chance on an unbet street (`<s>.stab.*` + `<s>.lead.*`) | raw                                 |

`vs.<s>.<stab|lead|raise>.<sm|bg>` is NOT a frequency: it is how often his own wager was strong when it was shown and not
mucked. `read.lifetimeLayer` says raw, blended or none.

## 3. The record

- `kh`: `[seat, hands]` the platform's lifetime profile held on each live opponent (every decision with a warm profile).
- `or`: `[seat, hands]` the deciding Horse's own memory held.
- route trail `src:kn:<stat>:<tier>`: a shared read the decision used and the tier that carried it.

## 4. Consumers

- `holdemThinViewBandReadsThePlatformRecord` (default OFF, 2026-12-24): the Hold'em band read of an own row under 8
  hands (`opponentKnowledge/thinViewBandRead.ts`; VPIP and raise rate from the row of this game and format).

## 5. Follow-ups (store work, no decision change)

Cash and tournament apart in the Hold'em lifetime profile; a PLO6 family; the packet on every decision; the session
layer for every declared statistic; river opportunities by position line and first bets by five size kinds.
