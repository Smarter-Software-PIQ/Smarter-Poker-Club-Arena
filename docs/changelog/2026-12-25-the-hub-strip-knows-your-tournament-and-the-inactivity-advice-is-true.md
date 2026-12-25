# The Hub strip knows your tournament, and the inactivity advice is true

## The strip

`public.hub_my_games(uuid)` now also returns the tournament the player is in (`entered`), live counts for each club the strip can show (`live`), the number of cash out requests waiting on them (`requests`) and each club's picture. The automatic club is only ever the one last played.

## High Inactivity

Admin Dashboard, Recommendations, read `club_members.last_active_at`. Nothing writes it: it was empty on all 1,622 active memberships. The code treats empty as inactive, so every club was told that every member was inactive. The count now comes from `ca_club_members`, which works from log-ins and presence. Two other screens fetched the sister column `last_active` and never showed it; they no longer fetch it.

## Why it broke

Two columns were added to `club_members` for activity and no writer was ever added. Reading them raised no error, so three readers trusted them. `tests/club-inactivity-reads-real-activity.law.test.ts` now fails if any screen selects either column again, and `tests/the-hub-strip-opens-on-the-club-you-play-in.law.test.ts` does the same for the strip.

## The March 15 memberships

Mason and johnny each hold a membership in KINGS CLUB and The Felt Society stamped 2026-03-15 15:40:37 Central, to the microsecond. One statement wrote all four. No migration in either history from that week writes them, so it was most likely a direct database write. Neither the actor nor an inviter is recorded on the rows. Neither has played from The Felt Society. Nothing was removed: johnny is an agent there and holds chips.
