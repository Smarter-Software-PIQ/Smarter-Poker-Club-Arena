# A paid cash out no longer keeps a club open

**What broke.** An owner of a club outside every union who had ever approved one
player's cash out could never close the club. The app answered "Resolve Every
Open Game, Cashier, Credit And Settlement Obligation First" with nothing left to
resolve.

**Why.** The count behind that sentence (`fn_club_retirement_impact_core_20260906`)
read every cash out with status `approved` as open. `approved` is the last status
a cash out ever has: the approval releases the held chips and stamps its
completion in the same transaction, and nothing changes the row afterwards. The
daily club certificate met the same wall and recorded it as a limit of the test
instead of a fault of the product.

**Now.** A cash out is open while it is pending, or approved without its
completion. Chips still held are counted by their own unchanged line. No club
closes by itself because of this: closing stays the owner's own act, and the
seven-day close still skips every club where a chip has moved.

**What stops it coming back.** `aPaidCashOutDoesNotKeepAClubOpen.pg.test.ts` runs
the old count and the shipped one on real PostgreSQL, and the standalone club
certificate now asks for, approves and declines a cash out on production, then
closes that club.

Migration `20261231173108_a_paid_cash_out_no_longer_keeps_a_club_open`.
