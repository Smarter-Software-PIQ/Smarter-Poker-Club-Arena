# An entry post is judged again on the roster that is dealt

Alerts 466779 and 466780. A new cash player may not come in on the small blind,
on the button, or between the two. The engine checked that when the player
posted and never again. If the big blind left before the cards went out, the
blinds were worked out without them and the new player could be dealt in between
the button and the small blind. It happened about once a day.

`holdMisplacedEntrants` now asks the same question of the final roster, once in
the dealing loop and once in `dealHand` after departures are locked out. A
misplaced entrant goes back to waiting with the agreement to post kept, is
charged nothing, and enters when the button has passed. Nobody is held if that
would leave too few players to deal.

The same happened to players moved from another table (alerts 467063 and 467066,
hand b3c7f66e). They were judged on the last hand's blinds, then two players left
and the button landed in front of them. They are now held by the same check.
They never post, before or after.

Evidence: `docs/production-alerts/evidence/466779-entrant-dealt-behind-the-button/`.
