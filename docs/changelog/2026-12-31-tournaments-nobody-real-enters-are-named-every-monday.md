# Tournaments nobody real enters are named every Monday (2026-12-31)

Owner, 2026-12-31 13:36 Chicago, after a 14 day audit of which Midway tournaments real players
enter: "go ahead and do all of these suggestions". One of them was a weekly scorecard that flags an
event no real player enters two weeks running, so the audit does not have to be asked for again.

## Why

The audit found the 100 Chip Mystery Bounty with 5 real entries in 13 nights, the 40 Chip Bounty
Freezeout with 4 in 14, and most satellites with no real player. The calendar had run that way for
weeks and no report said so.

## What it does

- `smarter_private.tournament_series_real_entries(first, last)`: for each active Midway Union series,
  the completed events in the window, how many a real player entered, the real entries (rebuys
  included) and the real players. A real player is an account that is not a Horse and not a
  certification, fixture or probe account.
- `public.fn_sp_digest_tournament_scorecard(day)`: on a Monday, when a series at least 14 days old
  ran twice or more in the 14 days before and no real player entered it, one line for the daily email
  naming those series, with every series' figures in its detail. Nothing on any other day.
- `public.fn_sp_digest_attention` adds the line to Needs Your Attention.

It reads only. It writes no chip, seat, roster, schedule or tournament row, pages nobody and changes
no schedule. Horses are counted as players everywhere else (CLAUDE.md 10.5); this reading is only
about which events people choose.

Run against production's rows for 2026-12-17 to 2026-12-31 the query names the Sunday 200 Deep Stack
and the Sunday Deep Stack Satellite 30.

## Proof

`tests/unit/tournamentScorecardNamesEmptySeries.pg.test.ts` installs the file in PostgreSQL.
