# A promo fee read starts with its pool

A promo's fee total was read from the day the promo rules began, November 17, however recently the promo was
given, so each rebuy, add-on and buy-in by a player with an open promo read a little more every day. It now
reads from one day before the promo's own pool opened. The totals are the same: 40 open accounts and 9,833 fee
rows were compared both ways on production.

A fee whose hand has no clock still stops the read when it falls inside the interval or in the day before it.
An older one no longer does, because it cannot change the total.

Migration `20261225021708`; proof `scripts/ci/test-promo-fee-window-starts-with-its-pool.py`; law
`tests/promo-fee-reads-are-bounded-by-their-window.law.test.ts`.
