# A promo fee is counted once (2026-12-24)

**What was wrong.** With two or more promos, the fees that paid off the promos were counted again
toward the 2x on winnings. 100 + 50 promo with 50 of locked winnings owes 700; everything unlocked
at 600.

**Why.** 20261224141921 takes the 4x bill from the promos still open. Paying it off closes them all,
and the ones without winnings left the bill while their fees stayed in the count.

**Fix.** A promo paid off while the pool was running stays in the pool, with its start, until the
pool's winnings clear. The cached fee state gets a new signature so no old figure survives.

**Damage.** None: read on production before this file, no gate still holding winnings had unlocked
since the rule went live at 19:12 UTC. 20 people with 252.60 of locked winnings were exposed.

**Pinned by** `tests/a-promo-fee-is-counted-once.law.test.ts`, which plays the stories through
production's own functions on a scratch PostgreSQL and shows the old body unlocking early.
