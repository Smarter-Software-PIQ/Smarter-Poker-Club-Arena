# A table's work is counted from rest to rest (2027-01-02)

"Each action lays the phone table out a counted number of times" failed twice in
WebKit on #15918, which changed no client code: 27 forced layouts where 14 are
allowed, then one pass on a table at rest.

## Cause

The test took one second without a pass as rest. WebKit on a runner with no
graphics chip can draw nothing for longer than that. Reproduced with each pass
timed: a pass asked for 1.9 s after opening ran at 5.6 s, and one asked for at
6.2 s, during the raise, ran at 12.2 s, inside the "at rest" check, with 29 forced
layouts because it did everything owed at once. The table asked for each pass at
the right moment; the browser drew no frame to run it in. So the test counted the
opening's first fit, and earlier bets, as the next action's.

## Change

The test waits for the table's own rest before it counts an action and after it:
three frames really drawn with no pass in them, and no animation, picture, font or
held pass still to come. The limits did not change (8 passes, 14 forced layouts,
700 style reads). Counted this way, Chromium and WebKit agree: 2 passes an action,
at most 12 forced layouts and 477 style reads.
