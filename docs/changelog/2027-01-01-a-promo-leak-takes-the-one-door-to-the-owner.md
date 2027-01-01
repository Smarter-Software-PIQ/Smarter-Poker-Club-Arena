# A promo leak takes the one door to the owner (2027-01-01)

**What was wrong.** On December 31 the hourly promo audit told him "Untracked Promo Credit Detected" three times: 6.51 chips at 10:35 AM, 10.01 at 11:35 AM and 3.50 at 12:35 PM.

**All three were false.** The stored runs (`ca_promo_leak_audit_runs` bd94d7f8, dabedffa, f14ca3eb) name ten prizes, 10.01 chips in all, of one KINGS CLUB player. Read again on January 1, all ten came from spins recorded as paying regular chips, because they were paid with bought Diamonds. Such a prize needs no play-through record. 20261231171047 taught the check that on the same day, and the 1:35 PM audit found nothing.

**Why it broke.** The audit wrote to the bell itself and was limited only to one message an hour. It never passed the door that files a finding once and reads it twice.

**The fix.** The audit files one finding and sends nothing. The gate reads the same credits again 30 seconds later, for the same window. The same leak an hour later is the same finding, and it closes when its own credits are read again and none is a leak. A second reading of a wrong rule proves nothing, so the rule matters first: on the old check that morning is one message, and on the check production holds since 20261231171047 it is none, because regular chips from bought Diamonds are right (ruling 27). Ten prizes from reward Diamonds with no play-through are still reported.

**What keeps it fixed.** `tests/unit/aPromoLeakTakesTheOneDoor.pg.test.ts` replays that morning before and after. A law names every function that can message an owner and fails when a new one appears. Fifteen others still say something about money past the door. The one to change first is `weekly_close_record`: on December 28 at 4:37 AM it said 0.00 against 262,248.51 while the documents were still being sent, and said they matched at 5:07 AM.
