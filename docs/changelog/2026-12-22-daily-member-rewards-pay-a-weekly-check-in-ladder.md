# Daily Member Rewards pay a weekly check-in ladder

**What was wrong.** Daily Member Rewards went live on 2026-12-06 (migration
`20261205234210`) paying 4 diamonds per date, 12 per 7 dates and 48 per 30 dates,
the same for VIP and free members, and only for Daily Missions. A World Hub visit
and a Club Arena check-in paid stamps and items, never diamonds. The programme it
replaced paid 10 to 55 a day. Measured on production on 2026-12-22: 56 diamonds
paid to 9 members in 17 days, while 205 members had visited and about 60 a day
checked in.

**Why.** No ruling set 4 / 12 / 48. `docs/DIAMOND-RULINGS.md` holds only the
platform allowance (ruling 18: 110 a day and 3,300 a month, 150 and 4,500 for
VIP), and the release pull requests (#12732, #12736) state the numbers without a
source. They arrived as literals: in six function bodies, a `CHECK (diamonds IN
(0,4))`, an index predicate, a view, the reward art catalog ("4 Diamonds", "Member
Limits Are 4 / 12 / 48") and the claim card ("Of 12 Left", "Of 48 Left"). Nothing
in the repository could tell the numbers were a choice, so nothing asked whether
they were the right one, and the card would have gone on showing them whatever
the database held.

**What changed (owner-approved 2026-12-22).** Migration `20261223045500`:

- `smarter_private.daily_v1_reward_terms` holds every amount and limit, one row
  per version. Version 1 is what the programme opened with, so a dated Staff Desk
  correction still pays what was in force on its earned date. Version 2 takes
  effect on the first whole Chicago date after install:
  check-in by day of the weekly streak 5, 5, 10, 10, 15, 15, 40 (VIP 10, 10, 20,
  20, 30, 30, 80); Daily Missions 5 (VIP 10); 60 a date and 600 per rolling 30
  dates per member (VIP 120 and 1,200); no 7-date limit and no platform ceiling.
- The check-in pays once per Chicago date, on whichever of the World Hub visit or
  the Club Arena claim records first, through `award_diamonds_v2` under the new
  catalog action `daily_v1_checkin`. The streak day is the run of consecutive
  dates with a hub or arena row in the existing journal. VIP is the profile test
  the issuer already applies, read when the payment is made.
- The one RPC, the Chicago date, the 28-slot item schedule, one receipt per
  reference, the wallet freeze and the platform allowance are unchanged. The
  issuer, the RPC and the profile guard are edited in place against their pinned
  production sources.
- The new route to the wallet (`daily_v1_settle_checkin`) is named in
  `fn_guard_profile_privileged_columns` in the same file. The unnamed route of
  2026-12-06 refused every mission for a day.
- Daily Missions streak milestones at 30 / 60 / 100 days pay 250 / 500 / 1,000
  (were 1,000 / 2,500 / 6,000). The 7 and 14 day rows and claims already recorded
  keep their amounts.
- Both clients read the numbers from the status response's `terms` and spell
  none. World Hub: the Passport page, the collection page and the reward list.

**Most a member can receive from the programme.** 600 diamonds in any 30 dates
(6 dollars), 1,200 for VIP. A perfect month without the limit would be 605 and
1,210, so the limit takes at most 5 and 10. For 65 daily visitors with perfect
streaks and missions every day: 39,000 a month if all are free members, 78,000 if
all are VIP. Milestones are separate.

**Not changed.** Horses, guests, fixture and certification accounts stay on the
routes they had (`daily_v1_uses_program` is untouched). The Staff Desk recovery
form still proposes 4 diamonds, which is right for every case on an opening-terms
date; for a date under version 2 the database requires 5 or 10 and says so, and
the general adjustment form with the recovery reason carries it.

**Guards.** `tests/daily-member-rewards-read-their-amounts-from-the-terms.law.test.ts`
fails a later migration that spells an amount or a limit in a Daily Member
Rewards function, a claim surface that spells one, and a check-in route the guard
does not name. `scripts/ci/test-member-daily-rewards-postgres.mjs` now installs
the migration on the captured production issuer and guard and executes each
streak day, the VIP double, the daily and 30-date limits, replay, a two-device
race across lanes, the platform allowance, the wallet freeze, a VIP membership
that lapses mid-week and dated corrections. A trigger on the terms table refuses
an edit of terms in force.
