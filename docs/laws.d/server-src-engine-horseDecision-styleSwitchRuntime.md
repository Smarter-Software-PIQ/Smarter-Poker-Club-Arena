# server/src/engine/horseDecision/styleSwitchRuntime.law.test.ts

A style option acts in a real fast or deep Horse decision only while a fresh, valid switch configuration says so: stopped, unreadable, invalid or off deliveries read as off within the stated bound, and an all-off configuration changes nothing.

Update 2026-12-13 (PLO-OWNER lead-20, hold the last good read): invalid or off deliveries still read as off within one poll interval. Stopped or unreadable deliveries now keep the last good read, with the stale or unreadable alarm and the held_last_good receipt at every read, and read as off only 30 minutes after that read (SWITCH_HOLD_LAST_GOOD_MS); the deep second look's own refresh enforces that bound.
