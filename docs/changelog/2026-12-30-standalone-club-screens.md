# Three screens a standalone club's players and owner see

Found in the December 30 check of every club outside a union.

- **Club Financials showed an error instead of the week.** A club gets its
  Diamond vault row with its first Diamond. Fourteen of the sixteen live clubs
  have no row, and the dashboard treated "no row" as a failed read, so the
  whole console said it could not be verified. No row with no error is now an
  empty vault, as the Promo Vault page already reads it. A row whose balance
  cannot be read still refuses.
- **The tournament result card lost the player's name and portrait.** It asked
  `ca_listed_profiles` for `player_number`, a column only `profiles` has, and
  the database refused the whole read. The name and portrait still come from the
  view, so an unlisted player stays unnamed; the ID is read from the player's
  own `profiles` row once the view has named them.
  `tests/the-listed-view-is-asked-only-for-its-own-columns.law.test.ts` keeps
  the view from being asked for a column it does not have.
- **The VPIP badge reported a correct rule as an error.** Classic games carry
  the floors in `ca_classic_vpip_floors`: 15 for Fixed Limit Hold'em and 20 for
  No Limit Hold'em and Short Deck. The badge's list had neither. The number
  shown was always right; the false error reports stop.
