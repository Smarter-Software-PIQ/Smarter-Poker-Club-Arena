# The Hub strip opens on the club you play in

The World Hub games strip sorted a player's clubs by `club_members.last_active`. Nothing writes that column after the join, so it equalled `joined_at` on 1,639 of 1,640 active memberships and the strip always named the newest club joined. The owner had last played from KINGS CLUB twelve hours earlier and was shown Club Savage.

`public.hub_my_games(uuid)` now uses the club pinned to a blue box on the player's own Hub, then the club they last left a seat from (`ca_seat_stack_exits`, at most 200 rows through its user index), then the newest joined. It also returns `clubs`, the player's live clubs in that order, for the World Hub's club picker. Every existing key keeps its meaning.
