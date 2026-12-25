# The money alarm is tested on real history, Horses are topped up in batches, and the owner can unfreeze from a screen

On 2026-12-23 every chip on the platform was frozen for 43 minutes. Two hand-run
calls to `fn_seed_horses_to_floor` had paid 660 Horses 2,355,159.70 chips in
under two minutes, and the money tripwire counted that as a drain. Nothing had
been scheduled and no chip was lost.

- **Replay gate** (`20261224171347`). A migration that replaces the tripwire now
  dry-runs its rule over the last 30 days of the ledger before it commits, and
  rolls back if it would have frozen ordinary business. Read-only, hourly, over
  the 30 days to 2026-12-24 the installed rule raises one alert (that top-up) and
  freezes nothing.
- **Horse top-ups in batches** (`20261224172057`). The same call plans the same
  amounts and pays them 50 Horses and at most 75,000 chips at a time, every five
  minutes, 900,000 chips an hour across all clubs. A killed batch is paid by the
  next run; nobody is paid twice; a short bank waits; a day-old request closes
  with an alert. The 2026-12-23 top-up would take under three hours.
- **Money Freeze** (`/money-freeze`, from Financial Admin). The owner reads the
  amount, the freeze line, the top categories, the routes, the recipients and
  whether it is a known routine, then unfreezes with a written reason and a
  confirm. The database still checks the owner, the session and the second
  factor, and keeps the audit. Nothing unfreezes on its own.
