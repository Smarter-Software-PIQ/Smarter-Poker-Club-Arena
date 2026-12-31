# The wait in a private match says when the buy-in comes back

**What happened.** A player who opened a Private Spin or Private Heads-Up waited behind a pop-up that said "Private Only". It named no refund time, closed the match on one tap, and answered a refused close with "Could Not Start A Private Game". The table's own Close button hid the reason completely. A match the server refunded was one short message on an empty table.

**Why.** The one time the client was given, `hold_expires_at`, is "now plus 15 minutes" on every read of a player-created private match. The real rules are in `spin_fill_policy` and `daily_window_policy`, which a player cannot read, and a Heads-Up has no waiting timeout at all: only the 3:00 AM close refunds it.

**The change.**

- `PrivateMatchWaitScreen`, a full page over the table for the creator and every seated friend: who is seated, a live countdown to the server's refund, share, invite, Remind Friends, and Close And Refund (a friend: Leave And Refund) with one confirmation, the server's real answer and a result page.
- `fn_private_match_refund_promise` (migration `20261231160616`, new and read-only) answers when a sweep would refund this match and which one, from the sweeps' own rows. Without it the page shows no clock and says so.
- Remind Friends sends the existing invite again (`fn_send_game_invite`) to friends invited from this screen who have not sat down. Five minutes between notices, three reminders a friend. A player who turned Table Invites off receives nothing.

- One question everywhere. The lobby row's button and the table menu's Leave Table (for the creator) used to close the match on one tap. Both now open the same confirm page, so the same words, refusals and result appear wherever the player started.
- The result page stays until the player leaves it. Two automatic exits in `TablePage` (the closed-table recovery and the cancelled-match exit) used to send the player to the lobby within seconds, before they could read what came back.
- The page wears the image header's thin chrome from top to bottom, never a thick frame, with the shared register pill, the table's EMPTY seat coin and the reward stage lighting.

**What stops it drifting.** `tests/a-private-match-promises-the-refund-the-sweep-makes.pg.law.test.ts` runs the promise beside both sweeps' production bodies. `tests/unit/privateMatchWait.test.tsx` holds the countdown to the server's instant on a fast, slow or correct phone clock, and covers every state and refusal. `tests/e2e/css/a-private-match-waits-on-its-own-page.spec.ts` runs the page inside the real `TablePage` in a browser.

**Needs** `20261231042409` (#15322) for Close And Refund to succeed.
