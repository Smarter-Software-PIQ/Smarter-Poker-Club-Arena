# Finished tournament scenes, and one starting-soon notice (January 2, 2027)

Owner, January 2, 2027: "the 5 chip bounty, needs the rest of its background image finished ... the "20 chip
bounty" has the same issue ... And fix any and all other images that have this same issue." and "when the Starting
soon" banner appears at the top, it also displays a slide in notification at the top, stop or remove that slide in
notifications for "tournaments starting soon"."

## The pictures

A lobby card crops its scene to the full width of the card. 42 scenes in `src/components/tournament/mtt-art` held
their object on the left and a dark blank on the right. Each now carries scenery to the right edge, taken from
another scene of the same library and matched in colour. The object itself is unchanged.

Three more (118, 119, 120: black diamond, limousine, gold car) had been cut out of their sheet in the wrong places,
so each showed a slice of its neighbour. They are recut on the real seams. Scene 108 (castle) gained a moonlit sky.

File names are unchanged, so every event keeps the picture it had. `tests/unit/everyTournamentSceneIsFinished.test.ts`
measures the right side of every scene and names any that is blank; it names the two reported scenes on the old files.

## The slide-in

`TournamentStartingTicker` raised the bar and also a toast at five minutes and at ninety seconds, plus a nudge for
inexpensive events. The bar already says all of it. The toasts, the nudge and the registration read that only fed
them are gone on every screen size. The bar and the phone push reminders are unchanged.
`tests/the-starting-soon-bar-speaks-once.law.test.ts` pins it.
