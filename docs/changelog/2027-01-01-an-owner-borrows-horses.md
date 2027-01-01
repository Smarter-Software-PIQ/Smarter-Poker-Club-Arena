# An Owner Of A Club Outside A Union Can Turn On Horses

2027-01-01. Owner order: an owner of a club outside every union can turn on Horses. It replaces the older line "Horses play only in Midway clubs (owner)".

**What it does.** The owner or a co-owner sets how many Horses at once (1 to 12) and the most chips the club bank may risk. A Horse from the cash roster, idle and booked nowhere, is lent the table's buy-in from that club's own bank and sits down in the same transaction. When it leaves, its whole wallet goes back to the bank and its membership ends. Winnings and losses are the club's.

**The limit.** Chips out on loan plus what Horses have lost since the setting was turned on. It is read and written under the lock of the club's own setting row, for a visit and for a rebuy the wallet cannot cover. Winnings never raise it. The cashier, the Horse top up and the treasury seat door refuse a borrowed Horse.

**No Horse-only game.** A borrowed Horse is refused a chair where no person is. When the last person leaves, every Horse at the table is asked to leave in that same transaction. When the only people left are sitting out, one Horse waits, and one cannot be dealt a hand alone.

**Off means off.** Off, closing the club and asking to join a union all ask every Horse to leave with the same forced departure request the engine already honours, so it finishes its hand and cashes out. A cash-out that finds the bank busy goes through: the chips stay counted as out on loan and the arrival door banks them at its next look, or the table does at its next step inside a hand. A late credit (rakeback, a refunded add on) goes to the bank in the transaction that paid it.

**Nobody waits for a Horse.** When a person leaves, the Horses' chairs are marked only if free, and anything that goes wrong is said and left to the next look, so a person's leave is never refused or held up. Off waits for nothing past the club's own setting row. Union tables, the Diamond Arena and tournaments are answered by one indexed look before any of this is called.

**Cash only.** Lightning is left out because the pool deals hands at tables its people are not at. Heads Up games, Spins and Sit & Gos are left out because a Horse that bought in and is waiting has no way home when its owner turns Horses off or the person leaves.

**The stage.** `smarter_private.club_horse_stage` holds one row, `certification`: only the club certificate's own clubs. The lead's migration moves it to `every_club` after the certificate passes its Horse case on production.

**Why each guard is in the database.** An engine from before this change, or after a rollback, meets the same answers.
