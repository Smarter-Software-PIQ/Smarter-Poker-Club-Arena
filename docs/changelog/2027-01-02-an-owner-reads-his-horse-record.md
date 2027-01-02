# An Owner Reads What His Horses Did, And Is Told Once When They Stop

2027-01-02. Owner order: a Horse record for owners, and one notice when Horses stop or cannot sit.

**What was missing.** The panel shows this moment only. Nobody could see what Horses had cost or won a club last week, or what rake their hands had brought. When the limit or a low bank stopped them, the only sign was a line on a panel the owner had to go and open, while his players sat alone.

**The record.** `fn_club_horse_record(p_club_id, p_days)`, owner and co-owners only. Totals, each day with something in it, and each of the last eight accounting weeks (Pacific, Monday). It is read from the lending record every chip passes through, so lent and returned equal the ledger to the chip. A visit counts on the day the Horse went home; visits still open are named apart and are in no total. Rake is all the club took from hands a borrowed Horse was dealt into, each hand once. It is beside the result and never in it. The record asks who was borrowed, never who is a Horse.

**The notice.** In the owner's bell, once a spell, when nobody can sit down because of his limit or his bank and no Horse is left playing. While Horses still play, the limit is only doing what he asked. The spell ends when a Horse sits down or he changes the setting, and within a day there is no second notice unless he changed it. He is also told once when Horses were stopped by Smarter.Poker, by a change of owner, or because the person who turned them on no longer runs the club. The certificate's accounts are never told. A notice that cannot be written never stops a Horse or a switch.

**Why no new job.** The engine's floor already writes what a club is waiting for on that club's own setting row. The notice hangs on that write.

**What keeps it.** `tests/unit/anOwnerReadsHisHorseRecord.pg.test.ts`: the record against the ledger over wins, a rebuy and a late credit, the midnight between two Pacific weeks, and a bank that goes up and down all day.
