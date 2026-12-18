# Home Games Features Can Be Paused Without A Release

Before: if Fill My Game, the open seats nearby list, Stream the Room or the
urgent alert email fallback misbehaved in production, only a release could stop
it. Rows that matter for a few days were also kept forever.

After:

- `20261218015901_home_game_feature_switches_schema` adds `hg_feature_switches`
  (four rows, all on) and `hg_ops_watch_state.last_expiry`.
- `20261218020023_home_game_feature_switches` adds `hg_feature_on` (a missing
  row reads as on), the service-role setter `hg_set_feature_switch` (a pause
  needs a reason; who and why are recorded), and `hg_expire_old_rows`. It edits
  two installed bodies in place, each pinned by md5 with its post-image
  declared: `hg_smart_fill` refuses `send` with FEATURE_PAUSED while Fill My
  Game is paused, and `hg_ops_watch` runs the expiry sweep at most once a day.

World Hub reads the other switches in the camera route, the email fallback and
the nearby list, and staff flip them on the Home Game Operations page. Proven on
PostgreSQL 17 by World Hub `__tests__/home-game-feature-switches-postgres.test.mjs`
against production's own `hg_smart_fill` and `hg_ops_watch`. No new schedule.
Nothing here moves a chip.
