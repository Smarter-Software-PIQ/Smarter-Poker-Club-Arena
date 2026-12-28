# 2026-12-28: a Hold'em tournament Horse no longer folds to a tiny bet it has the price to call, and no tournament Horse folds its last crumb at a price it beats

Two faults, one line. No-Limit Hold'em had no rule at all for a call priced at a sliver of the pot: the bar was the
price plus premiums sized for a stack-off (the flat 0.02, the commitment bar, the scare margin, the bet-raised and
one-pair shades), so a call that asked for a fraction of one percent needed 10 to 16 percent. And in tournaments the
Dec 27 repair left every all-in call out, so a Horse with 0.64 of a big blind left folded it into a pot of 582 with
its own estimate above the price (hand 63633494, the first live look after that repair).

Repair (no new option, no fitted number):

- No-Limit Hold'em tournaments and Sit & Gos, one ordinary board: when the call is under 0.15 of the final pot and
  under 0.15 of the stack, the bar's premiums shrink with the price on the existing curve; the tournament survival
  share is charged whole.
- Hold'em and Omaha high tournaments: an all-in call at a true price under 0.15 is on the same curve (when all in,
  the stack the fold keeps against the pot it gives up is that price); in Omaha the facing-bet value rule does not
  fold the bar's call there.
- When the fold would keep less than one big blind and no ladder is at stake (two players left, or no pay jump
  live; never in a satellite), the bar is the price plus the survival share only.
  It can only turn a fold into a call: every bet, raise and jam still reads the full bar. Cash, Short Deck, fixed
  limit, Hi-Lo, several boards, bomb pots, a call of 15% of the stack or more that is not all in, and every price of
  0.15 or more are untouched. Switching `tokenCallPrice` off turns it off (with the Omaha rules). Two existing
  assertions that pinned "an all-in call is never a token" were changed with it (declared in the pull request). Root
  cause: `docs/horse-root-causes.d/holdem-had-no-price-curve-for-a-tiny-bet.md`.
