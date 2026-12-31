# server/src/aFrozenMinuteIsNotAStalledAdmission.law.test.ts

`/health` counts a tournament table its manager cannot admit as stalled after 120 s, and time the platform was frozen is not part of those 120 s: the database refuses the withdrawal that brings such a table back until the thaw, so a break is never read as a new release stalling a table. A table stalled before the break, or still refused 120 s after it, is counted.
