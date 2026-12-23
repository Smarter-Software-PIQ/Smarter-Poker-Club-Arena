# What Horses' all-in decisions near the money are worth in prize money (weekly read)

Read-only. PLO lead-24 worker shortcalls24, 2026-12-21. Root cause it guards against:
`docs/horse-root-causes.d/the-all-in-call-price-read-no-prize-and-no-over-callers.md`.

    node scripts/ops/horse-tournament-prize-by-decision.mjs [--days 7] [--until <ISO>] [--json]

Run it weekly, and after any release that changes how Horses play tournaments before the flop. It reads every completed
regular No Limit Hold'em event of the window (no satellite) from the time its field nears the money, and values each Horse's
preflop all in, and each call of one, against folding: the event's real prizes, the field's real stacks, the recorded equity
of the all in (so the runout is no luck), and the measured cost of waiting. No hole card is read.

Reading it: a table per kind of decision (open all in, re-raise all in, cold call, call after own chips) and depth (15 bb or
less, 15 to 40), near the money as a whole and by stage. Units: hundredths of a percent of the prizes paid, with one standard
error, each Horse counted as one cluster. `LEAK` = 100 or more decisions and below zero by 3 standard errors; `WATCH` = 40 or
more and below by 2. Exit: 0 clean, 10 WATCH, 11 LEAK, 12 an event could not be read, 14 too few, 64 usage, 70 failed.

On `LEAK`: name the option that owns the spot, whether it is ON, and whether its receipts fired on those hands. A leak in a
spot an ON option "prices" is a pricing defect, not a reason to wait for a grade. In a knockout event the bounty a call can
win is not in these numbers, so a losing call there can still be right when the Horse covers the all in.

First run (Dec 4 to Dec 21 2026, 306 events, 21,753 hands): LEAK in the open all in (-6.6 +/- 1.8, n 3,076, and -28.8 +/- 8.6
at 15 to 40 bb) and in the cold call at 15 bb or less (-9.8 +/- 2.5, n 1,164); re-raise all ins gain (+16.4 +/- 3.3).
