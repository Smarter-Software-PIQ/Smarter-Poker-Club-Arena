# The last gaps between clubs (January 1, 2027)

What [one club cannot see into another](2026-12-31-one-club-cannot-see-into-another.md) left, each read again on production first.

## What was open, and why

- **The club's vault sent items to people who had left or were waiting.** `ca_promo_vault_grant` listed the statuses to refuse, and one of them, `left`, is a status nobody has: a person who leaves becomes `suspended`. It now asks for a membership in force. It also had two overloads, so a call without `p_op_id` matched both and was refused; the older one is gone.
- **A table's stakes and VPIP rule were answered to anybody.** `fn_cash_effective_buyin` and `fn_cash_vpip_status` run past row security and did not ask. To somebody outside the club, the table is now not found.
- **A club's message and settings were read by strangers.** `clubs` answers everybody about every club, because the join page, club search and the invitation need its name and picture.
- **The global leaderboard said what each player paid in rake.** No screen shows it. The column stays in the answer, so no reader breaks, and is empty. The board also answered somebody signed out, which no page asks, and no longer does.

## The message and the settings

- `fn_club_private_details` gives both to people in the club or its union, and every screen that shows or edits them reads it there. The revision comes in the same answer, so a save names the revision it edited.
- `fn_get_club_entry_message` asks the same question.
- Club search, the club list, the club banner and the club save named these columns and used none of them. They no longer do.
- `20270101063351` closes the four columns to signed-out visitors, in the daily window.

**Still open:** a signed-in account that asks the database directly can still read the two columns. The app already on phones names them in the reads that open a club, and a read that names a closed column fails whole. Close them to `authenticated` once those phones have the new app; nothing in `src/` stands in the way.

## Tests

`theLastGapsBetweenClubs.pg.test.ts` runs production's own functions on a real PostgreSQL, shows each gap, then applies both migrations. `a-clubs-message-is-read-through-its-own-door.law.test.ts` refuses a read of `clubs` that names the message or the settings.
