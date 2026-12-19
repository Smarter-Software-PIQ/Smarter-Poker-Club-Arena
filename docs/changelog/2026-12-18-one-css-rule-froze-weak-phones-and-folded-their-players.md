# One CSS rule froze weak phones and folded their players (2026-12-18)

## What happened

`maverick22`, a new player on a low-end Android phone, sat at NLH 0.05/0.10
Classic and was folded or checked by the server in all eight of his hands
(62825342 to 62825759, 3:03 to 3:21 PM Chicago): four timed out, one was checked
and then folded by a pre-action, three were recorded `disconnected`. He was
tapping throughout. His phone filed 14 "Engine authentication wait timed out"
(action, time bank, pre-action, heartbeat), 14 "Table Display Fell Behind The
Engine" with waits up to 29 s, and three buy-ins refused on the device. In the
14 days before, the auth wait hit five players, every one on Android.

## Why

Measured with the built app, the real table page and a CPU throttled six times:
one frame a second, a median 3.6 s before the page could run anything, single
freezes of 4.3 s.

1. `.table-page:has(.action-panel--raise) .table-hud__lower` made the browser
   restyle the whole page for every change on the felt. Removing only that rule
   took the median wait from 3.5 s to about 20 ms; keeping only that one
   page-level `:has()` rule reproduced the freeze.
   The production build carried a second one: the shared page shell shipped
   `body:has(#prerender-landing) #root` to every route, so the published table
   still restyled most of the page 110 times in eight turns after the first rule
   was gone. Only the browser gate, which runs the full production build, saw it.
2. `MastheadGameLine` re-measured on every render, because its effect was keyed
   on a `children` array that is new each time. Each measurement forced that
   restyle on the spot: 42% of all main-thread work.
3. `DealerButton` repeated its whole felt search on every render: 15%.
4. Every engine request crossed a dynamic import before it was sent, even with a
   valid sign-in. A browser delivers that on its own task, and on a saturated
   page the task lost to the 15 s deadline. The tap and the heartbeat were
   dropped on the phone, so the engine saw a seated player go silent.

The December 6 slow-phone work bounded the backlog this caused. It did not
remove the cause.

## Fix

- The rule is deleted. `ca-raising`, which the raise panel already set, hides
  the same row, and React now keeps it in its own class string. A tap's effects
  run before the next paint, so nothing flashes. Moving that effect to the
  layout phase was tried and dropped: it made the desktop WebKit table rest an
  all-in about 20px away (the post-it scene, 4 of 4 against 0 of 4 on main).
- The shell hides `#root` with a sibling selector, `#prerender-landing ~ #root`.
- The masthead line measures when its text or its box changes.
- The dealer button searches when one of its inputs changes.
- A stored sign-in with more than 90 s left goes straight on the request. A
  missing or expiring one still refreshes, and the login is still checked again
  immediately before sending.

Same harness after: 20 frames a second, median wait 9 ms, longest freeze 0.56 s.

## What stops it coming back

- `tests/a-weak-phone-can-always-act.law.test.ts` (five cases, all red on the
  parent): no new `:has()` on `.table-page`, no measuring on an idle render, and
  a tap that is sent while the auth module is undelivered.
- `tests/live-turn/phone-table-layout.pw.ts`, in the required browser gate:
  over eight ordinary turns the built table may restyle most of the page fewer
  than 30 times (2 now, about 360 on the parent). A count from the browser's
  own trace, so a slow runner cannot trip it.
