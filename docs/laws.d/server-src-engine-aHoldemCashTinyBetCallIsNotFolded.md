# server/src/engine/aHoldemCashTinyBetCallIsNotFolded.law.test.ts

A No-Limit Hold'em cash call at a tiny price, for a small share of the stack, is not folded by stack-off premiums (2026-12-28, the cash half of the Hold'em tiny-bet repair): the recorded turn fold of hand 63046097 is a call on every seed and a fold on nearly every seed with `tokenCallPrice` off; per seed the rule gives the answer it gave before or turns a fold into a call, never a wager and never a new fold; the same call for a fifth of the stack is decided as before; cash is in scope on the same line as tournaments.
