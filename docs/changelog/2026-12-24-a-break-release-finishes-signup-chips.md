# A break's release finishes the signup chips it refused (2026-12-24)

The engine half of `2026-12-24-hand-sent-signup-chips-count-once.md`. When a
maintenance break releases, `onReleased` asks
`fn_ca_finish_break_held_signup_chips` once for the players whose signup chips
that break refused. It runs off the release path, never throws and has no
schedule. The database function comes with migration `20261224204212`; until it is
installed the call reports an error and nothing else happens.
