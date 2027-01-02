# Turning Borrowed Horses Off Everywhere

Use this when borrowed Horses are costing clubs chips through a fault of ours, or play badly enough that no club should have them. One club's trouble is that owner's own switch in Club Settings.

**What it does.** One row, `smarter_private.club_horse_stage`, moves from `every_club` to `certification`. In that same transaction every other club's setting goes off, no bank lends another chip, and every Horse is asked to leave. Each finishes its hand and takes its whole wallet to the bank that lent it. The owner's panel says Smarter.Poker turned them off.

**The normal route, a merge.**

```bash
node scripts/ops/club-horses-emergency.mjs off "why, in one line"
```

Commit the file it prints, open the pull request, merge it. It is not an engine change, so it waits for no cutover.

**When chips are being lost right now.** Send the one statement in that file straight to the database, then merge the file so main records it. It is a change to one row and not a schema change, so the break window and the nightly schema freeze do not refuse it, and sending it twice does nothing. This is the active-outage exception in CLAUDE.md, Production DDL policy rule 11.

**Sit & Gos and tournaments alone.** Since 2027-01-02 a club's Horses may also play its events, behind a stage of their own (`events_stage`). `off` above stops those too: every Horse leaves each event that has not started, with its refund, in that transaction. To stop events and leave the cash tables as they are, use `events-off` in the same script, and `events-on` to open them again. A Horse in an event that has started plays it to its end either way, because people paid for that field.

**Check it.**

```sql
SELECT stage, moved_by, changed_at FROM smarter_private.club_horse_stage;
SELECT count(*) FILTER (WHERE enabled) AS still_on FROM smarter_private.club_horse_settings;
SELECT club_id, count(*), sum(lent) FROM smarter_private.club_horse_visits WHERE status = 'open' GROUP BY 1;
```

`still_on` is 0 at once (the certificate's own club may have it on during a run). The open visits reach 0 as hands end, normally within two minutes. A table that was busy at that instant is asked again by the floor's next look. A Horse in a started event stays open until that event ends. If other visits stay open, the engine is not finishing hands: that is an engine incident, and the chips are still counted in the visit.

**Turning it back on.** The same script with `on`. It turns Horses on for nobody: after an emergency, no bank lends a chip until its own owner or co-owner turns Horses on again. His limits are still there.

While it is off, the live proof of migration `20270101230728` reads false. That is this switch doing its job.
