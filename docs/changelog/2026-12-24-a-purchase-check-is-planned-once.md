# A purchase check is planned once (2026-12-24)

The Nightly 35K add-on break closed at 21:06:25 CST with 115 Horses unserved. The event serves one purchase at a time and
one purchase took about 0.14 s. A rolled-back purchase, read function by function, spent 30% of its time in `LANGUAGE sql`
functions, whose queries Postgres plans again on every call.

Three of them are asked 18 times a purchase: the promo fee fingerprint, "does this event have a final receipt" and "is
this a chip event". They are plpgsql now, with the same query, and keep their plan. `scripts/ci/test-purchase-checks-are-planned-once.py`
compares their answers over the same rows (identical) and their time (6 to 10 times less).

This is part of the repair. `20261223153536` (time-ordered money ids), which installs in the 04:00 break, removes most of
the disk reads of a purchase. The next Nightly 35K shows both.
