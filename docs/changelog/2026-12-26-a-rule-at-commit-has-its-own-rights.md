# A rule that runs at COMMIT has its own rights

The engine's own database lane for hand saves and purchases went live with the 4 PM Central swap on December 26. In
its first twenty minutes 40 of about 730 calls ended with an unknown outcome. Every one was the same refusal, at COMMIT:
`permission denied for table clubs`.

The rule that closes a cash session when a seat empties (`zz_close_session_when_seat_vacated`) is deferred. It runs
after the lane's function has returned, and it ran with the caller's rights: through the gateway that is the service
role, on the lane it is a login that may read nothing. So every save on the lane that emptied a seat was rolled back
and then saved by the gateway. Nothing was lost or charged twice; the attempt was wasted.

- Migration 20261226222605 gives the rule its owner's rights, like every other deferred rule on the poker tables.
- `test-money-has-its-own-lane.py` had no deferred rule in its world, which is why it passed. It now plays this one,
  before and after the migration.
- The full-size check on every migration pull request refuses a new deferred rule that runs with the caller's rights.
- The engine's log says why an outcome is unknown (the database's five-character code, or that the connection was lost).
