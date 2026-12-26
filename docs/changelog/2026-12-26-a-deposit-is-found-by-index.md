# A member's deposits are found by index (December 26, 2026)

**What was slow.** `fn_ca_net_deposits` read every chip ledger row a member ever had to find the few that were deposits or claims. One member at 1:10 AM CST: 5,947 rows and 6.8 s to find 4. It is asked inside a cash buy-in above the promo stake limit, an entry above the promo entry limit, cashout requests, the cashout screen and the promo report, and on December 25 from 10:11 PM CST inside tournament add-ons.

**Why.** The category lists it filters by were in no index, so the cost grew with play.

**The fix.** Migration `20261226071135` adds two partial covering indexes whose predicates are exactly those two reads. No function text or answer changes.

**What keeps it fixed.** `tests/a-members-deposits-are-read-by-index.law.test.ts` fails when a category list grows past its index.

**Checked.** On a throwaway PostgreSQL 16 with 200,000 ledger rows, both functions returned the same values for 50 members before and after, and both new indexes were used.
