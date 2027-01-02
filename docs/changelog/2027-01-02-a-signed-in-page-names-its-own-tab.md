# A Signed-In Page Names Its Own Tab

**Seen.** The live Daily Challenges proof failed on January 2: the browser tab read "Poker Arena Daily Challenges | Smarter.Poker" for a signed-in player.

**Why it broke.** #14728 gave nineteen addresses a public page with its own title for search engines. `RouteSeo` writes that title when the address opens and again when the public details finish loading, and did so for signed-in players too, over the title the app's own page had just set (Weekly Challenges, Cashier, Achievements).

**Now.** On those addresses a signed-in player keeps the page's own title; a visitor and a crawler still get the public one. `tests/unit/aSignedInPageNamesItsOwnTab.test.tsx` runs both.

**Two live checks caught up with the app.**

- Club Data counted the Columns tool before the first roster had arrived, read "no tools", and failed when it appeared. It now waits for the roster's own count.
- The tournament ladder check gave the closing slide five seconds. It now requires the ladder to be closed at once and allows the slide longer on a busy runner.
