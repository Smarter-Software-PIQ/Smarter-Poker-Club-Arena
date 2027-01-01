# 2026-12-31: a task that opens in its own tab opens again

A player's Help Ticket about "Blast it!" led here. Every Offerwall.GG launch from Club Arena since December 27 (13,
by four players) was approved by World Hub and then opened nothing. All of the World Hub page's launches started.

**Why.** World Hub answers `openIn: 'tab'` when any step of a partner's link is not on our frame list. #14499
(December 25) turned that into a link. #14595 (December 26) moved launches into the drawer and refused it, and its
tests and two law files were rewritten to require the refusal, so every check stayed green. The server and World Hub's
own page kept the tab answer: two readers of one contract, and nothing compared them. A `market://` app listing, which
Android partners answer with, was refused the same way. Which of the two each launch met was not recorded.

**Now.** The tab answer is a link the player taps, to the address the task was listed with and no other, after the
start is on record. `market://` and `itms-apps://` listings open as their https page; World Hub sends them that way too.

**What holds it.** `tests/fixtures/micro-task-launch-answers.json` lists every answer the route gives. World Hub proves
the route gives exactly those; `tests/unit/earnDiamondsFeed.test.ts` proves each one opens here. World Hub's click
receipt records which answer was given.
