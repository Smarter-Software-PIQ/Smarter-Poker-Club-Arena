# A Standalone Owner Runs His Own Recurring Tournaments

**What was wrong.** A standalone owner could create a recurring tournament, but only the Union page had a control to switch one off. Cancelling today's event did nothing about tomorrow's.

**Why.** The manager was built on the Union page in August. The database has always let a standalone club's owner, co-owner and admins switch their own schedules.

**Fix.** The club's Tournaments page lists its recurring tournaments with their days and times, artwork, and a Turn Off or Turn On button. It replaces the artwork-only list that was there. Events already on the board stay until they are cancelled, exactly as for a union.

**Cannot come back.** `clubRecurringSchedules.test.tsx`.
