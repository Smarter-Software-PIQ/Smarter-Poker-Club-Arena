# The Prices Facing A Re-Raise Are Fast (2026-12-25)

The replay that grades Horse options now holds how each opponent answers a re-raise and a 3-bet, as a live decision does (tooling only).

Two default-off PLO4/PLO5 options, omahaPreflopJamFacingReraiseIsPriced and omahaReraisedCallVsRaisePriced, now price a re-raised pot on card ids: 133 to 7.4 ms, 43 to 2.9 ms (heads-up) and 51 to 4.8 ms (another player in the hand). Every number is unchanged, no option is switched and no live decision changes. Authority files corrected: the jam option's declared evaluation did run and failed; the out-of-position 3-bet rule's speed fix already merged in #12034; the PLO6 commit-zone relief is held off-only in the registry.
