# Promo Limits Are The Same For Everyone

**What broke.** The 50 chip entry limit and the small stakes limit on promo chips let every Horse through.

**Why.** The first limit (`20261225020100`) was written with that line, the next (`20261225162013`) copied it, and both tests said "a horse is not limited", so the tests held the mistake in place. Nobody had decided it, and Dan's standing rule says the opposite.

**The fix.** The line is gone from both. Read on production first: 997 of 1,000 Horses hold deposits, the smallest balance of own chips is 6,865, and each Horse registers on its own, so events still fill.

**Also.** The promo job asked about every sent promo not yet played, 1,474 of them, every 15 minutes. It now asks only about promos at least seven days old.

**What stops it.** `tests/promo-limits-are-the-same-for-everyone.law.test.ts` gives a person and a Horse the same chips and compares every answer, refuses `is_horse` in any of sixteen promo limit functions now or in a later migration, and counts which promos the job asks about.
