# The guarantee forecast holds at exactly 80%

The 100 Chip Mystery Bounty's horse entries are planned from expected rebuys and
add-ons. That plan was checked against rates measured up to December 22. The four
nights since (December 23 to 26) had more rebuys, 0.91 to 1.12 an entrant, and
horses now take exactly 80% of the add-ons.

Those four nights' rates are now replayed through the real planner in
`aBountyGuaranteeCountsEveryPaidEntry.law.test.ts`, from the opening field of each
of the last seven nights (131 to 203), with exactly 80% adding on. Every one covers
the 40,000 guarantee and stays under the owner's 55,000. No rate was changed.

Known limit: at the highest rebuy rate, an opening field of 225 would end at
55,620. Horses are only 32 to 48 of an opening field; the rest hold seats won in
satellites, so the plan cannot shrink it. No night measured has opened above 203.
