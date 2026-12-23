# The First Week Is Free, And One Function Answers Who Is VIP

Date: 2026-12-23. Migration: `20261223065216`. Built on `20261223044912` (the monthly allowances).

Owner rulings, December 22, 2026: a new player gets the first week of VIP features free, from the first seat, and one
server answer says whether a player is VIP, on the free week or on a pass.

## How It Was

Nine functions each decided VIP from `profiles.is_vip` in their own words. `fn_reveal_rabbit_hunt` left Lifetime out, so
it capped a Lifetime member. `fn_purchase_feature_v2` knew only Lifetime, so it would charge a monthly VIP for the
big-blind stack, offline protection and auto time bank that the card includes. Lending anybody the table features meant
writing `is_vip`, and everything that pays a member (chips, Diamonds) follows that flag.

## What Changed

- `fn_vip_entitlement(player)`: `lifetime`, `vip`, `trial`, `pass` or `none`, when it ends, what it includes, and the
  count its use goes against. `fn_vip_entitlement_meter(player, feature)` adds the allowance and what is used.
  `fn_vip_entitlement_report(player)` is the same as JSON for the World Hub server. `fn_my_vip_entitlement()` takes no
  argument and is the only one a player can call.
- The nine readers ask it: the two rabbit hunt doors and the price preview, throwables, the time bank debit and its two
  allowance reads, the feature purchase and premium table designs.
- A session feature that is included is answered `included`, cost 0, to a VIP, a player on the week and a pass holder.
  Consumables stay on sale to all of them. A design lent by the week or a pass can still be bought to keep.
- Free week and pass use is counted in `vip_feature_usage_monthly` under its own key (`trial`, `pass:<id>`) in place of
  the month, so a week that crosses a month end is not refilled and a new pass does not start used up. Receipts say
  `vip_trial` or `vip_pass`.

## Off Until It Is Turned On

`vip_trial_program.opened_at` is NULL at install, and while it is no week can start: a seated player without VIP is served
and charged as before. A migration of its own turns it on, once, when the engine and the client read the answer:

```sql
SELECT public.fn_vip_trial_open();
```

It takes no date, a second call changes nothing, and no client role may run it. Only a seat taken after that moment starts
a week. Everything else here (passes, the nine readers) works from install.

## The Free Week

Seven days (168 hours) from the first seat of any kind after the switch. 125 rabbit hunts, 125 throwables,
1,000 time bank seconds: a quarter of `fn_vip_monthly_allowances()`. One a person: an account that shares a verified
phone or a device with one that had a week, or held VIP, gets none. An account with neither a verified phone nor a known
device waits; its week still counts from its first seat. Nothing writes `profiles`, a subscription, a chip, a Diamond or a
cosmetic.

## Why The Seat Does Not Know

A trigger on `table_seats` would run inside every buy-in, take its locks for as long as the buy-in lasts, and fail it on
any error it did not catch (a statement timeout cannot be caught). It would also need the table's lock to install. The
seat already records when it was taken, so the week is read from `table_seats.joined_at` and
`cash_player_session.opened_at`. The row in `vip_trials` is written later, by the engine's allowance read for the player's
first hand or by the first use, through `fn_vip_trial_record`: it never raises, takes one advisory lock only if it is
free, and gives up on any table lock after 250 ms. Without the row every reader gives the same answer.

## Horses

The same code path. Every Horse holds Lifetime VIP, so none starts a week and nothing about them changes.

## What Still Decides For Itself

In the engine: the previous-hand rabbit hunt (`ServerTableEngineSettlement.callerHasActiveVip`), the Smarter HUD
(`PlayerHudEntitlement`, `handlers/playerHud.ts`) and the 45 second reconnect protection (`reconnectProtection.ts`, fed by
`services/supabase/tables.ts`). In the client: the all-in squeeze, the big-blind stack, auto time bank, and every label
that reads `utils/vipStatus.ts`. Each needs `fn_vip_entitlement` or `fn_my_vip_entitlement` in place of the profile row.
Until then a player on the week or a pass does not get those there.

## What Guards It

- `tests/unit/vipEntitlement.pg.test.ts` installs the real migrations in order on a private PostgreSQL server and asks
  every reader at every edge, then opens real connections for two accounts of one person, one last free hunt asked for
  twice, and a seat taken while the trial tables are locked by somebody else.
- `tests/who-is-vip-has-one-answer.law.test.ts`.
- `tests/vip-monthly-allowances-have-one-source.law.test.ts` now follows the allowance through the one answer.
