# VIP monthly allowances: 500 rabbit hunts, 200 time banks, one server source (2026-12-22)

Owner ruling, December 22, 2026: a monthly VIP gets 500 rabbit hunts a month (it was 100) and 200 time banks a month,
counted as 200 uses of 20 seconds, so 4,000 seconds (it was 120 seconds). Throwables stay 500. Lifetime VIP stays
unlimited. A player who is not a VIP is charged exactly as before.

**How it was.** Each allowance was a literal inside the function that metered it, and each of those functions was
written by a different migration that copied the number from the one before:

| Number           | Where it was written                                                     | First written            |
| ---------------- | ------------------------------------------------------------------------ | ------------------------ |
| 100 rabbit hunts | `fn_reveal_rabbit_hunt` (`v_free_cap`)                                   | 20260823141355           |
| 100 rabbit hunts | `fn_consume_rabbit_hunt`, then `_v2` (`v_vip_monthly_cap`)               | 20260825, 20260907081603 |
| 100 rabbit hunts | `fn_rabbit_hunt_charge_preview` (`v_cap`)                                | 20261102165142           |
| 120 seconds      | `fn_time_bank_allowance` (twice), `fn_consume_time_bank`                 | 20260818                 |
| 120 seconds      | `fn_time_bank_allowance_v2` (twice)                                      | 20260907081603           |
| 500 throwables   | `fn_use_throwable_v2` (`v_free`)                                         | 20260907081603           |
| all of them      | `VIP_MONTHLY_ALLOWANCES` in `src/services/VIPService.ts`                 | before 2026-09-05        |
| 100 rabbit hunts | the Auto Run Rabbit Hunt setting's sentence in `useUserTableSettings.ts` | -                        |

Twelve copies in nine places, and nothing compared the page with the server. That is the same shape that had the VIP
page printing perks the server did not give on 2026-09-05 (the long note in `VIPService.ts`). Changing an allowance
meant finding every copy by hand; one missed copy is a promise the server does not keep, or a charge the page did not
mention.

**Fix (20261223044912).** `public.fn_vip_monthly_allowances()` holds the numbers, keyed by the feature name the usage
tables already use: `rabbit_hunt` 500, `time_bank_seconds` 4000, `throwable` 500, `emoji_pack` 1200, `tag_pack` 1000.
`public.fn_vip_monthly_allowance(<feature>)` returns one of them and raises on a name it does not know, so a mistyped
feature never reads as an allowance of nothing. The seven metering functions now call it. Each body is production's own
text with only the literal replaced; the migration refuses to install over any other pre-image and checks the
post-image. No price, credit order, receipt, lock or grant changes. Use already recorded this month is kept: a VIP who
had used 100 rabbit hunts or 120 seconds has the rest of the new allowance left.

**Client.** `src/constants/vipMonthlyAllowances.ts` is the one client copy. `VIP_MONTHLY_ALLOWANCES` is built from it.
The VIP page, the membership plate, the VIP cards dialog and the profile show the time bank allowance as time banks
(200), not seconds; the plate shows whole time banks left. The Auto Run Rabbit Hunt sentence reads the number. No
layout changed.

**Engine.** Not changed. It seeds a player's bank from `fn_time_bank_allowance_v2` and takes rabbit hunts through
`fn_consume_rabbit_hunt_v2`, so it follows the database with no release. `server/src/engine/TimeBankEngine.ts` (header note and
`DEFAULT_CONFIG`) and `ServerTableEngineBase.ts` still say "120 seconds" in comments and in a fallback default that
seeded banks never use; those are for the engine owner to reword.

**What guards it.**

- `tests/vip-monthly-allowances-have-one-source.law.test.ts`: the newest database definition, the client copy and the
  ruling must agree; the newest definition of each of the seven functions must read the source; no migration from this
  one onward may meter VIP use against a number of its own; no client file but the one copy may write an allowance in
  an object or a sentence. It proves it recognises every old shape against the bodies this migration replaced.
- `tests/unit/vipMonthlyAllowancesOneSource.pg.test.ts`: runs the real migration over those bodies on a private
  PostgreSQL server and meters each allowance at its edge (the 500th rabbit hunt is free, the 501st costs 5 diamonds;
  4,000 seconds and not one more; the 500th throwable is free; Lifetime unlimited; a non-VIP unchanged).
- The migration itself: pre-image and post-image md5 checks, a check of the ruled numbers, and a run of each body
  before COMMIT.

**To change an allowance later:** one new migration that redefines `fn_vip_monthly_allowances()`, the client copy, and
`RULED` in the law, in one pull request. World Hub repeats the numbers in its Diamond Store copy; change
`src/data/vipMonthlyAllowances.js` there in step.
