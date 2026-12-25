# A thaw of many promo grants ends on time (2026-12-24)

The 16:00 CST engine break should have ended at 16:05:00 and ended at 16:10:32. The new engine was not the cause: it
adopted the break at 16:01:23. Crediting the break to 16,519 open promo grants, 200 at a time, took longer than the 90
seconds a thaw has, and a late thaw then books 4 seconds for every one of those 83 calls.

Grants now move 3,000 at a time (`20261224221502`). The same grants finish in under ten calls, each credited once.
Proof: `scripts/ci/test-promo-expiry-thaw.py`, which also shows the previous worker unfinished after forty calls.

The receipts of one batch are now marked as a single id range instead of being joined to the batch. On a fresh table the
join compared every due target with every receipt: 7.7 s for one batch of 3,000 in the proof, 87 ms as a range.
`scripts/ci/test-promo-expiry-thaw.py` runs 16,519 grants before (not finished after 40 calls) and after (8 calls).
