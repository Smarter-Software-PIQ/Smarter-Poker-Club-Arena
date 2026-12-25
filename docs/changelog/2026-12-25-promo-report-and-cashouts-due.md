# Owners See What Promos Cost And What Is Due

**What was wrong.** The promo report showed chips given and cashouts approved, in a table squeezed by its own inline styles. It never said how many players received promo chips, what those players paid in fees, what came back to the fund or who became a depositor. An owner could not see which promo cashouts were waiting for the payout day, or that two of them belonged to linked accounts, without opening each request.

**Fix.** The report now carries those figures, for 7 or 30 days. Fees are labeled as all of those players' play, because the promo did not necessarily cause them. A deposit counts only when it came after the first promo chips and was not taken back. A new list shows every pending promo cashout with its amount, payout date, total owed and linked-account flag, and opens the existing cashout queue. Owners, co-owners and admins only.

**Weekly report.** Each club owner with human promo activity in the last 7 days gets one notice, Mondays from 9 AM Chicago. It rides the existing promo notice step, so a failure becomes an incident.

**Before the migration is installed** the page keeps working: the new figures and the list are simply absent.

**Wording.** The card no longer says Human anywhere. It says Promo Chips Locked, Promo Winnings Locked and Promo Chips Expiring In 7 Days. The figures still leave horses out.

**Speed.** The depositor rule is asked only about players whose first deposit falls in the window. Asked about every promo player, the largest club took 5.6 seconds from cold, close to the 8 second limit; now it takes about 0.15.
