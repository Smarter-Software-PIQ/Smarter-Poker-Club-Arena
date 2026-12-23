# Home Games: Category Stars Are Stored, And The Review Reminder Opens The Form

`20261223000714_home_game_review_category_stars_and_reminder_link`, recorded
byte for byte in World Hub, which holds the screen and the PostgreSQL test.

- `commander_home_game_reviews` gets `game_quality`, `host_rating` and
  `location_rating`: nullable, 1 to 5. The form asked for them and nothing
  could store them.
- Changing one of them marks the review edited, as the overall rating does.
- `fn_home_game_recap_prompt` linked to `/hub/home-games/<slug>/games/<id>`, a
  page that does not exist. It now links to the room page with
  `?review=<game id>`.
- The author of a review hidden by moderation could unhide it with a direct
  update of their own row. The browser roles can no longer change those columns.

Nothing here moves a chip or a diamond, adds a schedule or touches a live
relation. An ordinary install.
