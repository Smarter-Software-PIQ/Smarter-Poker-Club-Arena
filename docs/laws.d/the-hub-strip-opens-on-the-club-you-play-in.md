# tests/the-hub-strip-opens-on-the-club-you-play-in.law.test.ts

The World Hub games strip names the club the player pinned, then the one they last played from, then the newest joined. It never sorts by `club_members.last_active`, which nothing updates after the join.
