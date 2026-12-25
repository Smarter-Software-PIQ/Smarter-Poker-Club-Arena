# Each Paid VIP Month Keeps A Cosmetic

Owner-approved 2026-12-22 (the VIP plan). Migration `20261224144437`.

A member may wear every VIP frame and aura while the card is active and lost all of them the day
it ended. Now each paid invoice, the $1 signup included, gives one to keep, and the 3rd, 6th and
12th paid month each add a loyalty frame.

- `fn_vip_member_cosmetics()` is the schedule, and the only place it is written: ten existing
  auras and frames for the months, then Obsidian (3), Royal (6) and Diamond (12). Gold is left out.
- `fn_vip_grant_member_cosmetics(user)` writes the `avatar_unlocks` row both apps already read and
  a row in `vip_member_cosmetic_grants`: once an invoice, once a loyalty mark. Run again, it gives
  nothing. `sp_cosmetic_is_owned` already honours an unlock after VIP ends.
- A trigger on `vip_paid_invoice_terms` runs it inside the settlement. A lock or timeout is raised
  so the webhook retries; any other fault goes to `financial_alerts` and the payment stands. The
  next paid month gives what was missed.
- Only a paid invoice gives anything: not the free week, a pass, Lifetime or an operator grant.
- The signup months already paid were given their first one by the migration.

**After the tenth month there is no art left.** The month stays owed and is given when new art is
added to the end of the schedule. Nothing was drawn for this.

Guard: `tests/unit/memberCosmetics.pg.test.ts`, on a private PostgreSQL server.
