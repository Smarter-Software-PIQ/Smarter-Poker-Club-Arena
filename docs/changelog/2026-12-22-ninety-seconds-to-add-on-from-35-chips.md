# Ninety seconds to add on from a 35 chip buy-in

Owner, December 22, 2026: "Well then give it 90 seconds for the add on period, only for tournaments with a 35 chip buy in or higher."

**Why.** An event's add-ons are bought one at a time in the database, 140 to 160 ms each. In 60 seconds the Nightly 35K served 370 Horses and left 307 without the add-on.

**What changed.** `server/src/tournament/addOnBreakLength.ts` holds the rule for the engine and the browser: 60 seconds, or 90 when `buy_in_amount + buy_in_fee` is 35 chips or more (3,500 Diamonds in a Diamond event). Today that is Nightly 35K, 100 Chip Mystery Bounty and Sunday 200 Deep Stack. Free Buys stay at 60.

- The purchase pass was capped at 60 seconds. It now runs for the whole break, so the added time is not spent reading the field again. A 90 second pass counts one `warned` elimination sweep in the scheduler's own metric; no alert reads it.
- The lobby and table countdowns, the break card and the Details tab show the event's own length.
- The database's own refusal of a level change covers only the last 60 seconds until `20261223050020` installs (its own pull request). The engine already holds the level clock for the whole break.

**Expect.** At tonight's pace 90 seconds serves about 560 of a 680 Horse field. `AddOnBreakLeftHorsesUnserved` can still fire on the Nightly 35K.
