# holdemCashWeakPairTurnCallIsPriced: Authority For The Live Switch

**State: OFF** (ships dark; default OFF in source, read `=== true`; switchable `off / shadow / on_shadow / on`). Registered by migration `20261222181253_horse_option_register_cash_weak_pair_turn_call_priced`. **Evidence NOT MET (not graded yet).** Its bars were written and hashed before any option code (lane record `plo-lead16-01BNteGa/cashtwo25/BARS-A.md`, sha256 `20243dd72908e7f37a228a47ca25411e46b9ff79b298f104f380ca535b6763a4`), on Horse-only hands with every card known dealt from the first midnight (Chicago) after the build is pinned; one grade, at least 2 full days and 150 removed calls, run by the lane lead. Nothing here claims MET.

Built 2026-12-22 by lane lead-24 worker cashtwo25 from the independent check of the week's cash audit (`cashkinds25/REPORT.md`, kind 3). Root cause: `docs/horse-root-causes.d/the-weak-pair-turn-call-never-read-the-wager.md`.

## What It Does

No Limit Hold'em cash (table and Lightning), one board, the turn, two players live; not All-In-Or-Fold, no bomb pot. The Horse holds a weak pair (one pair made with a hole card, or a pocket pair, below the highest board card, nothing better) and faces the street's first bet or a raise of its own bet (code: `HorseHoldemCashWeakPairTurnCall.ts`, `HorseLogic.holdemCashWeakPairTurnCall`, after every other Hold'em cash facing-bet option).

A CALL the decision would make is priced: realization x equity x the pot after the call, less the call. Equity is the measured share of such wagers from each of six strength regions, by kind (bet or raise), size, the bettor's flop line and the pot type, times the Horse's exact equity against that region with the river dealt out. Realization is the measured share of raw equity a weak pair's turn call turns into chips, by strong draw and position. At or under 0 the call becomes a fold. No size threshold is written anywhere: big bets fall out as folds because the measured range behind them is strong.

It never turns a fold into a call and never touches a raise. Top pair or better, no pair, the flop, the river, a third player, tournaments and every other game pass through.

## Prior anchor

- Baseline: the reference decision, kept wherever the option does not price and for every fold and raise.
- Population weight: `HorseHoldemCashTurnWagerRanges.json`, 26,194 heads-up turn wagers between Horses, 2026-12-04 to 2026-12-21 (Chicago), each cell pulled toward its parent with 20 pseudo wagers; realization from 4,032 weak-pair calls, each cell pulled toward all calls with 200.
- Own record: the bettor's own shown wagers are not read; one table for every bettor.
- No unshown cards: the table is a population count built offline from Horses' own dealt cards; at a decision the engine reads public actions, stacks and the deciding Horse's own cards.

## Evidence

Not graded. Development figures (Horse-only hands, every card known, the hands that found the option, never grade evidence). Both actions are valued on the same decisions: every call is a call really played, worth its realised chips from the decision on; the fold is 0. Price against realised is within 2 SE in all seven cells of size and draw, on the full fit and with each half of the window priced by the other half.

Priced by the other half: removed calls -7.1 +/- 1.9 big blinds (n 1,426; by half -12.5 +/- 3.3 and -4.4 +/- 2.2); removed with no strong draw at 3/4 pot or more -14.7 +/- 4.5 (n 175); facing a raise -21.7 +/- 7.5 (n 147); removed draws -1.0 +/- 4.1 (n 339); kept calls +4.1 +/- 0.8 (n 2,606).

Not proven: people. A person's cards are not in the table and the calls against a person are few (removed 18 at +3.1 +/- 9.2, kept 24 at +9.1 +/- 7.4 in this window). Horses' turn sizes tell strength far more finely than the four size cells; the option does not read that, because it is the Horses' own habit and goes stale with every change to it.

## Replay

- Replay: NOT RUN (the lane's one grade replays the recorded decisions of its window through the pinned build)

## Tests

`server/src/engine/aHoldemCashWeakPairTurnCallIsPriced.law.test.ts`; its place in the reference node is held by `AReferenceNodeRuleIsAReferenceReturn.law.test.ts`.

## Off Status

- Off status: needs a test. Its one grade is cashtwo25/RUN-GRADE.sh (bars BARS-A.md), on hands dealt from 2026-12-24; the lane lead sets the end of the window.
