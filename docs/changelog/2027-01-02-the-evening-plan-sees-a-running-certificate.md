# The Evening Plan Sees A Running Certificate (2027-01-02)

Evening Release Plan run 53275592386 (3:01 AM Chicago) said 04:00 would keep the current engine, because the owed commit
a2db6293 had no certificate. Backup was testing it at that moment, and the same report estimated the end 13.7 minutes
before the selection. The certificate came at 3:16, 04:00 sealed a2db6293, and the report stayed red on main all day.

`decide` now has a verdict of its own for this, CERTIFYING, and it is green. It needs all of it: the run that is executing
tests a commit newer than production whose certificate is pending, its finish is estimated from measured runs, and that is
before the selection. A late, unknown or unrelated run is NOT_READY as before, and so is a migration the rules refuse.
