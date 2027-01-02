# A rule our own account made stricter is recorded (2027-01-01)

**What was wrong.** The provider account watch raised a critical alert on December 19 and December 27 because a GitHub ruleset had changed. Both times the change was one more required check, set by GitHub account 254329056, the account every agent signs in as. The watch never read who made a change.

**What changed.** World Hub's job hands over who made each version of a ruleset. A change is recorded as a warning for the agents only when our own account made every version since the last reading and nothing was loosened. An unknown account, a history that cannot be read, a removed check or rule, an added bypass and every other kind of change stay critical.

**What did not need a change.** The nine `ProviderAccountEvent` alerts of December 27 to 30 were lists of setting names made with the Vercel command line. They show names and no values. World Hub #5240 stopped counting them on December 30; the two daily runs since found nothing. They were made by the one Vercel account that agents and the owner both use, so the watch cannot say which of them it was, and no account was put on a list for them.

**What keeps it fixed.** `tests/sql/provider-account-watch-2026-12-11/run.sh` section 12 and `our-own-ruleset.sql`; `tests/a-provider-account-change-reaches-production-alerts.law.test.ts`.
