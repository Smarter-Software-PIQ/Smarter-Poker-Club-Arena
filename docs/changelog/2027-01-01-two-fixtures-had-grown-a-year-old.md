# Two test fixtures had grown a year old

From midnight UTC on January 1 the full check of main failed for everybody (alert 467071, run 53103897024). CI runs each
test that reads the clock at five later moments. One is the last evening of the year in Chicago, which became
December 31, 2027. Two tests hold dates from December 2026:

- `vipWeekOffer.pg.test.ts` asked about fixed dates but opened the free week 60 days before the day it ran.
- `promo-unlock-rules.law.test.ts` asked the daily promo report about December 26, 2026. The report refuses a day more
  than a year old, correctly.

Both are now pinned to the dates they use. No product code changed.
