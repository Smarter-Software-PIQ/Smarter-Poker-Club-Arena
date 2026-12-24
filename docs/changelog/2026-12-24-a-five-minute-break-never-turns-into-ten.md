# A five-minute break never turns into ten

The break of December 24 22:00Z held every table for ten and a half minutes.
Four breaks since December 15 ran long, two of them on December 24.

**Cause.** Before play resumes, the thaw moves every running deadline forward,
including the expiry of each open promo grant. It took 200 grants a call at
about one call a second, inside a 90-second allowance. The number of open grants
doubled in five days to 16,519. The thaw missed its release by about four
seconds and was then charged a 336-second reserve.

**Fix** (`20261224221502`). The promo step takes 3,000 grants a call and marks
its receipts as one id range. The amounts, the receipts, the four-second budget and
`fn_thaw_platform` are unchanged.

**Guard.** `scripts/ci/test-promo-expiry-thaw.py` thaws 16,519 and 50,000 grants
on a real PostgreSQL and requires a 300-second release.
`PlatformFreezeRanLong` reports any break still on nine minutes after its
announcement.

**Still open.** `fn_thaw_platform` estimates its reserve at 200 grants a batch.
If a new engine starts too late to finish the credit, that break still waits
longer than it needs. The function is pinned by the engine release proof, so
changing it is separate work.
