# tests/a-finished-tournament-is-not-paged-as-frozen.law.test.ts

Migration 20261231081458 makes the owner page route (fn_ca_a_real_alert_reaches_the_owner, kind tournament_frozen) read the status of the tournament an alert names: a COMPLETED or CANCELLED tournament sends nothing and leaves the page state untouched, a running or unreadable one pages as before, the probe replays the 2026-12-31 page before COMMIT, and a later full redefinition of the route that drops the status read is refused (PLO4 Heads-Up 2 and three more finished heads-up Sit & Gos were paged as frozen on 2026-12-31).
