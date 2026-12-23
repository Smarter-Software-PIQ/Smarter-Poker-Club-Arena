# One activity cap covers every repeatable diamond reward

Owner-approved 2026-12-22 (the VIP and diamond rewards audit). Migration
`20261223065439`. Installs after `20261223045500`, the check-in ladder.

## What was wrong

What a person could earn in a date depended on which function paid it.

- The reward catalog: 110 a date and 3,300 a calendar month, VIP 150 and 4,500, written
  into `award_diamonds_v2` and copied into the bonus readout.
- Challenges: 4,000 a date. Trivia: 2,000. Rows of `diamond_engine_daily_caps`, checked by
  the journal trigger after the payment, so the only answer over the limit was an exception.
- Easter eggs: outside every daily limit, up to 1,000 each.

Nothing added the lines up. Over the 30 days to 2026-12-23 a horse earned about 6,400
diamonds from activity. Two people passed 3,000, and one of them passed 600 in a date.

The `catalog_v2` line, 500 a date, also carried one-time grants, so it refused the 1,000
profile survey every time. Nobody has been paid it.

## What it is now

`smarter_private.diamond_activity_terms`, one row per version:

|                           | Free  | VIP   |
| ------------------------- | ----- | ----- |
| A Chicago date            | 300   | 600   |
| 30 rolling Chicago dates  | 3,000 | 6,000 |
| Social, a date, inside it | 50    | 50    |
| One easter egg, inside it | 100   | 100   |

**Inside:** check-in, Daily Missions, Challenges, trivia solo modes and their prize wheel,
social actions, repeatable training rewards, easter eggs, and any other catalog action
with `counts_toward_daily_cap`. **Outside:** one-time grants, referrals, purchases, PvP and
tournament winnings, Diamond Spins prizes, streak milestones.

The limits are the same for every account. The count starts on the date the migration
installs: earlier earnings are not held against anyone.

The journal trigger counts every credit in the transaction that pays it, under the
person's wallet row lock, and refuses one over the limit. Each path asks for its room first
under the same lock, so a member never meets that refusal:

- **Catalog rewards** pay the room that is left, then answer `daily_cap` or `monthly_cap`.
- **An easter egg** that does not fit is deferred whole and stays unclaimed.
- **A trivia run** pays the room and always settles.
- **The trivia wheel** does not take the spin when there is no room.
- **Challenge claims** are paid oldest first while there is room. The rest stay in the vault,
  named in `limitedIds`, and do not block the ones behind them. The 7-day claim window
  (ruling 3) is unchanged and still applies to a reward that is waiting.
- **A monthly Challenge** pays 500 to 800, more than a free member's whole date. It is paid
  in parts over several dates and the vault shows what is still owed.
- **The horse claim run** is not changed. The refusal keeps the rule name it already defers
  to the next Chicago date.

A repeated request is answered from the journal or its receipt before any room is asked for.

## Also in this migration

- **First purchase pays 100, was 25, and is now paid.** No row of it existed: the store and
  the reward list described it and no code awarded it. The card settlement does now, once
  per person. Someone who bought before gets it on their next purchase.
- **The 2,000-a-month lifetime grant stops for horses.** Owner ruling 2026-12-22, a listed
  exception to `CLAUDE.md` 10.5. The 24 other lifetime members are unchanged, and lots
  already granted to horses are left alone.

## Left as it was

- Share-streak milestones (50 to 500 at 3, 7, 14 and 30 days) stay outside the cap. The
  plan does not name them, and 500 could never be paid inside a 300 date.
- `award_trivia_run_v2`, `complete_daily_challenge`, `award_diamonds` and
  `claim_lucky_wheel_spin` have no caller in either app. They do not ask for room. If one is
  used again, the trigger refuses anything over the cap.

## Guards

- `tests/one-activity-cap-covers-every-repeatable-reward.law.test.ts`
- `scripts/ci/test-diamond-activity-cap-postgres.mjs`: the migration over the production
  bodies on a scratch PostgreSQL. Every path, both limits, free, VIP and horse accounts,
  replays, eight connections racing one person, and a writer that skips the check.
