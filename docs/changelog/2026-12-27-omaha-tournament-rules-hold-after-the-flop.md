# 2026-12-27: Omaha tournament Horses keep their restraining rules when they have 14 big blinds or less left

Audit of one player's 816 heads-up PLO4 Sit & Go hands (Dec 26 to 27): after the flop the Horse faced a bet 473 times,
230 of them with 14 big blinds or less left. In those 230 none of the Omaha rules that price a call or stop a raise
ran: the preflop push-or-fold line was being asked on every street with the stack the Horse had left. Ten all-in
raises without the nuts (three of them named in the audit as breaking standing owner rules) and a flush folded at a
19% price with 62% of the stack in were all in that zone.

Repair (no option, PLO4 and PLO5 tournaments, flop, turn and river): the nuts-only raise rule, the bar on draw raises
out of position, the facing-bet value rule and the paired-board fold's price exception keep holding whatever the Horse
has left, when it faces a bet or a raise. It can turn a raise into a call, a call into a fold and a fold into a call by
its price (with the tournament survival premium). It changes nothing first to act and adds no bet, raise or all-in. Before
the flop, cash, PLO6 and Hold'em are untouched. Root cause:
`docs/horse-root-causes.d/omaha-tournament-rules-left-the-hand-at-14-big-blinds.md`.
