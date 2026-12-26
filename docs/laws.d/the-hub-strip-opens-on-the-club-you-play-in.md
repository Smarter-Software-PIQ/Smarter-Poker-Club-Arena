# tests/the-hub-strip-opens-on-the-club-you-play-in.law.test.ts

The World Hub games strip opens on the club the player last played from, then the newest joined, and counts tables, tournaments and cash out requests only from their own live memberships. A seat held now and the last tournament entered count as play. Cash out requests follow the decision card: management, or the agent over that player while the request is neither sent up nor for promo-only chips. It never sorts by `club_members.last_active`, which nothing updates after the join.
