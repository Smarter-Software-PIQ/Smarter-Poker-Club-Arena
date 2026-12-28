# 2026-12-27: an Omaha tournament Horse no longer folds to a token bet it has the price to call

Owner, 5:36 PM, heads-up PLO4 Sit & Go hand 63596051: the Horse folded one pair to a river bet of 60 into 584. Its own
estimate was 15% against a price of 8.5%.

Two rules folded it. The committed bar added 0.02 and a 0.05 scare margin, both sized for a stack-off, to the price; the
curve that shrinks them on a token price (2026-11-12) was cash-only. And the facing-bet value rule, which prices every
bet under 40% of the pot in one size bucket, folded the call even when the bar was cleared (hand 63556083).

Repair (no new option, no new number; Omaha high tournaments and Sit & Gos, one ordinary board, no bomb pot): when the
call is under 0.15 of the final pot AND under 0.15 of the Horse's stack, the bar's premiums shrink with the price as in
cash, except the tournament survival share, which is charged whole; and the facing-bet value rule does not fold a call
the bar made. It can only turn a fold into a call. It adds no bet, raise or all-in. A call that is all in or costs 15%
of the stack or more, cash, Hi-Lo, Hold'em and every price of 0.15 or more are untouched. Switching `tokenCallPrice`
off turns it off (with the cash rule). Root cause:
`docs/horse-root-causes.d/a-tournament-tiny-bet-call-was-folded-twice.md`.
