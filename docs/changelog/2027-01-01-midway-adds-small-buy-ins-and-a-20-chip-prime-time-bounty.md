# Midway adds small buy-ins and a 20 chip Prime Time bounty (2027-01-01)

Owner, 2027-01-01 00:55 Chicago: "make a couple other smaller tournaments from 3-10 chip buy in's
small guarantees. change the 40 chips bounty to a 20 chip bounty (and make sure you adjust the
guarantees accordingly)".

## What changed

Migration `20270101070025_midway_adds_small_buy_ins_and_a_20_chip_prime_time_bounty.sql` adds four
series to `fn_ca_midway_weekly_catalog()` and their board rows. Every time is America/Chicago, every
series runs every day, and the fee is one tenth of the entry as on the 3 Chip Turbo.

| Series                          | Start             | Entry       | Bounty | Guarantee | Terms copied from       |
| ------------------------------- | ----------------- | ----------- | ------ | --------- | ----------------------- |
| Prime Time 20 Chip Bounty (NLH) | 8:00 PM           | 18 + 2      | 5      | 750       | the 40 chip 8:00 PM     |
| 5 Chip Bounty (NLH)             | 11:30 AM, 7:15 PM | 4.50 + 0.50 | 2      | 250       | Breakfast Turbo         |
| 7 Chip Turbo (NLH)              | 3:15 PM           | 6.30 + 0.70 | none   | 350       | Breakfast Turbo         |
| 10 Chip Deep Stack (NLH)        | 3:45 PM           | 9 + 1       | none   | 500       | Morning Grind Deepstack |

The Prime Time 20 Chip Bounty keeps the 40 chip event's 15,000 stack, 8 minute levels and
registration close at level 10. Its price, bounty and guarantee are each half: 40 to 20, 10 to 5,
1,500 to 750. A guarantee covers the whole pool, prize and bounties together (owner 2026-12-22), so
42 entries cover 750 exactly as 42 covered 1,500. It takes rebuys at 20 chips until registration
closes, as every bounty MTT does (owner 2026-10-21); the 40 chip event was the one authored
freezeout.

Active series 25 to 29, weekly starts 176 to 211, weekly guarantees 392,050 to 406,750. No installed
series changed. No two events share a start.

## Which nights still show the 40 chip event

The engine posts 72 hours ahead. "40 Chip Bounty Freezeout - 1.5K GTD (NLH)" was already posted for
**Friday January 1 and Saturday January 2 at 8:00 PM**, and those two run as posted: 36 + 4, 10 chip
bounty, 1,500 guaranteed. Nothing is cancelled, edited or refunded. The Prime Time 20 Chip Bounty
carries `startTimesEffectiveFrom: 2027-01-03` with an empty `previousStartTimes`, which is the
spawner's own way of saying a series did not exist before a date, so its first night is **Sunday
January 3**. Without it both events would have stood at 8:00 PM for two nights.

The three small series carry no first date and post as soon as the engine next reads the board.

## Why the times are not the round ones first proposed

- 5 Chip Bounty: 7:30 PM is the Wednesday PLO Stack, so the evening start is 7:15 PM.
- 7 Chip Turbo: 3:00 PM still holds a 100 Chip Mystery satellite posted under the old timetable for
  January 1 and 2, so it starts at 3:15 PM.
- 10 Chip Deep Stack: 4:00 PM holds the same kind of posted satellite and sits 15 minutes from the
  4:15 PM Nightly 35K satellite, so it starts at 3:45 PM.

## Why a new series and not the old 8:00 PM row

The order was to change the 40 chip bounty. Its catalog row (`a70c1028-2000-4000-9000-000000000001`)
is named by id in the tournaments trigger `fn_ca_bounty_mtt_rebuys_until_registration_closes`, which
writes 36 + 4 onto every new occurrence of that series and holds it a freezeout (owner 2026-10-27).
Reusing the id would have sent a 20 chip event through a rule written for a 40 chip one. The old row
stays in the catalog, inactive and unchanged, and the 20 chip event is a series of its own that the
general bounty rule applies to. The trigger was not edited.

## Found while reading the board, not changed here

Yesterday's timetable change left three shared starts among occurrences posted before it: 9:30 AM on
January 1 and 2 (a 100 Chip Mystery satellite posted under the old times beside the 3 Chip Turbo)
and 9:00 PM on January 1 (the 100 Chip and the 10 Chip Mystery Bounty). They end on their own after
January 2. The catalog itself has no shared start.

## Proof

`tests/unit/midwaySmallBuyInsAndPrimeTimeTwenty.pg.test.ts` runs the migration in PostgreSQL against
production's catalog as read on 2027-01-01 (`tests/fixtures/midwayWeeklyCatalog.2027-01-01.json`):
each new series field by field, every installed row unchanged, no shared start, no new paid event
under 20 chips within 15 minutes of another, the satellites still 42, 14 and 5 starts a week, and a
second run refused.
