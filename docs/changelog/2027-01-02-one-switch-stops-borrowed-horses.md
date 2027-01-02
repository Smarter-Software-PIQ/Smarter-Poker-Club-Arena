# The Owner Stays In Charge Of Borrowed Horses

2027-01-02. Owner order: an emergency off for borrowed Horses, a club that changes hands under them never strands a chip, and the limit cannot be started again by pressing the switch twice.

**What happened before** (run on real PostgreSQL with Horses seated in several clubs). Moving `smarter_private.club_horse_stage` back to `certification` stopped every bank from lending at once. It asked nobody to leave, and every club's setting still said on. The clubs were stopped one by one only when the engine's floor next asked for arrivals, so a floor that was down or held stopped nobody. The owner was told the reason was his club, and his panel vanished while Horses still held his chips. A club given to a new owner went on lending the new owner's bank. So did a club whose co-owner had turned Horses on and then lost the role.
The limit started again with every off and on: with a limit of 500, a player taking chips from Horses on purpose could have 500 from the bank as often as somebody pressed the switch. A co-owner could also raise the number the owner had chosen.

**Why.** The stage was a fact other functions read; nothing acted when it changed. The setting kept who changed it last and never asked whether he still ran the club. Losses were counted from the moment of the last On, because that was the only date the setting had.

**Now.**

- The row does the whole job in its own transaction: every club it leaves out is turned off and every Horse is asked to leave. Each finishes its hand and takes its whole wallet to the bank that lent it. A table that is busy at that instant is asked again by the floor's next look.
- Moving it back turns nobody on. After an emergency no bank lends a chip until that club's own owner or co-owner turns Horses on again. His limits are still there.
- Horses stand on the word of the person who turned them on. They stop when he no longer owns or co-owns the club, or when the club has a new owner. Lending stops from the moment the role changes; the chairs are asked at the floor's next look. The new owner may turn them on at once.
- Losses count for seven days, whatever is switched, lowered, raised or handed over in between. The limit is the most the bank can be down to its Horses in any seven days: chips out now, plus what they lost in the last seven days less what they won.
- Only the owner raises the limit past what the owner allowed. A co-owner may turn Horses on and off, lower the limit and put it back. Where no owner has chosen a number, a co-owner's stands, because he already has the club bank. The record of each change says what had been lost in the seven days before it, and the state gives it to the screen (`lost_7_days`, `owner_max_chips`, `may_raise`).
- `scripts/ops/club-horses-emergency.mjs` writes the emergency migration. `docs/ops/club-horses-emergency-off.md` says when and how.

The live certificate reads `lost_7_days` and sets its limit to what the run needs on top of it, so its standing club is never stopped by its own earlier runs. "The limit is never passed" is still proved, against both numbers.

**What was already right, and is now tested with more than one table and with wins and losses:** closing the club, a suspended club, a pending union application.

**For Horses in events.** Every stop goes through `club_horses_stop`. "Unregister before the start, finish after it" belongs there, once. The limit reads only what a visit lent, returned and when it closed, so a visit for an event counts in full until it closes.

**What keeps it.** `tests/unit/oneSwitchStopsBorrowedHorses.pg.test.ts` (12 of its 16 cases fail on the bodies before this), `tests/unit/horseLossesCountForSevenDays.pg.test.ts` and `tests/a-club-outside-a-union-borrows-horses.law.test.ts`, which holds the newest body of each function to it.
