# Referral Notices Keep The Day

Migration `20261226071553`, law `tests/referral-notices-keep-the-day.law.test.ts`.

**What was wrong.** "Your Friend Hasn't Verified Their Phone Number Yet" rang a phone at 3:37 AM on
December 25.

**Why it broke.** The 9 AM to 8 PM rule was added where World Hub sends messages. This notice is raised
inside the database by an hourly job, and the database sends every notice to the phone.

**What stops it now.** The job answers before it reads anything outside those hours. Nothing is written
for a player who waits, so the first run after 9 finds them. The law plays all 24 hours. The Monday
rakeback run pays at 4 AM as before; only its notices wait.
