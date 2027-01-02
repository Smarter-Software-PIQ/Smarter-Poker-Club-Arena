# The rank recount is not a browser door

Any signed-in player could run `recalculate_leaderboard_ranks`. It only re-ranks the scores of one promotion, so nobody could gain chips with it, and `promotion_leaderboards` has no rows.

It was open for one browser method, `PromotionService.updateLeaderboardScore`. Nothing called that method, and it could not have worked: players may only read the table. The method is deleted, the function is closed to browsers, and both lists of reviewed exceptions are now empty.
