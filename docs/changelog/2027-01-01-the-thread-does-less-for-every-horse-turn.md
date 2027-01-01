# The Thread Does Less For Every Horse Turn (2027-01-01)

On December 31 from 8:30 to 9:30 PM the engine's one main thread was full, and
cash tables waited for their next hand. Changing the order of its work cannot
empty a full thread. Two repeated costs of every Horse turn are gone:

- **The settings were read by name for every decision.** All 366 of them, to find
  the few a hand changes. The answer belongs to the published version, which is
  frozen, so it is worked out once for it. Bench, Node 22: 34 to 0.2 microseconds
  a decision.
- **The size of what a Horse knows was measured with an object per value.** Those
  values are frozen before they are measured, so they are read directly. Bench:
  88 to 12 microseconds for 1,600 values. They are made anew for each hand a
  player plays.

In the CPU samples of that evening (runs 53076564037 and 53080409853) the two
functions took 3.0 to 3.5% of the thread. Most of that is removed; the exact
part needs a sample at prime time.

No decision changes: the sizes, refusals and options are the same values.
