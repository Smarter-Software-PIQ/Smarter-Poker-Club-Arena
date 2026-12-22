---
group: Hold'em
options: [holdemCashFiveBetJamIsPricedByDepth]
guards:
  [
    aHoldemCashFiveBetJamIsPricedByDepth.law.test.ts,
    aDepthRuleOfOneFormatIsDeclaredForTheOther.law.test.ts,
  ]
---

### holdemCashFiveBetJamIsPricedByDepth (cashtwo25, 2026-12-22): a cash Horse facing a 4-bet moved all in on one fixed bar at every depth

- Symptom: in No Limit Hold'em cash, queens and ace-king moved all in as a 5-bet 100 to 300 big blinds deep and lost 22.4 +/- 8.6 big blinds a time (n 79, Horse-only hands, every card known, Dec 4 - Dec 21); under 100 big blinds the same all in did not lose. The independent check of the week's audit had it at -27.9 +/- 10.8 (n 65).
- Why and how: (1) the 4-bet that is not all in is exactly aces, kings, queens and ace-king in combination proportion (2,613 4-bets), heavier in aces and kings past 275 big blinds, and it never folds to the all in (0 of 305). So the all in has no fold equity and queens hold 0.41 against what they run into: the all in wins or loses the whole stack at 0.41, and its price falls with every big blind of depth (queens break even near 85 big blinds). (2) `HorsePreflop.ts` moves a hand all in facing a 4-bet at two places and neither reads the depth: the 4-bet value branch ("strength over the 4-bet bar and three raises: all in", the place queens actually go in) and the 5-bet block's bar (0.95 plus a small deep step). (3) Nothing on the node read what a 4-bet is or how it answers an all in.
- Why tournaments had a depth rule and cash did not: the "deep 5-bet discipline" of 2026-10-25 (past 60 big blinds only aces and kings put the stack in) was written inside the 5-bet block as `isTourney && effectiveStackBB > 60`, out of a tournament measurement (70 shoves, -18 big blinds each). A condition keyed on one format says nothing about the other, and nothing recorded that cash had been left out. The cash audits looked at 3-bet and 4-bet frequencies until the week of Dec 15.
- Fix (behind the option, default OFF): heads-up against a 4-bet that is not all in, where the bar says all in, the all in, the call and the fold are priced in chips on the measured 4-bet range at that depth and its measured answer to an all in, and an all in that is not the best of the three becomes the call or the fold. Applied only against a 4-bettor whose public record is inside the players the range was measured on. Aces are never moved.
- Found on the way: (a) kings and aces move all in by the premium rule in the wager rules, not by these bars, so this option does not reach them; by the table kings past 275 big blinds are -14 a time (measured -99.9 +/- 68.7, n 7): for the lane lead, with the owner ruling on aces. (b) Calls of a 4-bet realize 0.26 +/- 0.16 of their raw equity (n 380, -12.6 +/- 4.8 big blinds a call). (c) The tournament depth rule sits below the 4-bet bar, so a tournament hand over that bar may still move in above it: not measured here.
- Hardening: `aDepthRuleOfOneFormatIsDeclaredForTheOther.law.test.ts` finds every statement of `HorsePreflop.ts` that tests the format together with a stack depth, and each must carry a `FORMAT-DEPTH-RULE` tag whose record (`docs/horse-format-depth-rules.json`) says where the other format's counterpart is declared or why it has none. Eleven existing statements are recorded. The same law pins that the cash price is read at both all-in places and nowhere else.
- Guard: the two laws above.
- Gap (open): a 4-bettor with a loose or thin public record (most people), heads-up tables, a third player in the pot, a 4-bet that is all in (priced by `holdemCashPreflopAllInCallIsPriced` against loose players only). People's 4-bet range is not measured (13 4-bets in 18 days).
