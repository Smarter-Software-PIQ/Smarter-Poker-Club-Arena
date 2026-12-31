# Home Game Alerts Obey Their Switches

Before: World Hub's Alert Settings has Game Reviews and Hosting Opportunities,
but the shared database map did not know the alerts under them (the review
request, the local demand alert and the invitation to host). Their sender reads
the switch itself. The delivery trigger and Club Arena's bell did not, so to them
these alerts were always on.

After: `20261231084438_home_game_review_and_hosting_alerts_obey_their_switches`
adds the five names to `fn_notification_type_pref_key`, and
`src/lib/notificationTypeMute.ts` has the same five with World Hub's labels.

Also found: on December 23 a migration added four agent and referral alerts to the
same function by editing it in place. The law that compares the database with the
app reads the newest file that writes the function out, so it never saw them, and
the app offered no switch for those four. They are under Club Announcements in the
app now, as they already were in the database. The function is written out whole
again, and the law refuses a newer change that is not.

Not an engine change: the poker engine does not use this function.

Regression guard: `tests/a-turned-off-notification-type-is-never-delivered.law.test.ts`.
