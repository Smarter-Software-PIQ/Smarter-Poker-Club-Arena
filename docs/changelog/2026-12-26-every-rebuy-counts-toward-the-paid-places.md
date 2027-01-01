# Every Rebuy Counts Toward The Paid Places (2026-12-26)

Dan, on the Nightly 35K: "THE MIN CASH IS TOO ... HIGH! ... IT PAYS 15% OF THE TOTAL FIELD WITH FIXED PERCENTAGES... PAYING 5X FOR A MIN CASH IS CRAZY. AND EACH REBUY SHOULD BE CONSIDERED ANOTHER PAY OUT. IT SHOULD BE 208 PLACES PAID?" Then: "DO NOT CHANGE TODAYS' PAYOUTS... WE WILL RESTRUCTURE THIS FOR FUTURE EVENTS".

**Cause.** Paid places were 15% of the players. December 26: 725 players made 1,390 entries, 109 places were paid, and the last got 5.2 buy-ins. The last place also takes the cents left by rounding, so on December 20 to 23 it was paid 0.01 to 0.04 more than the place above it.

**Changed.** `fn_ca_entry_payout_structure`, for every MTT starting at or after 12:00 Chicago on December 27:

- 15% of players plus rebuys, rounded down, and never more than half of the players still in when entries close. December 24 Dinner Break PLO closed with 193 entries and 22 players left: 28 places would have paid people already out.
- Places 10 down pay in bands. The last paid place sits 0.01 of a percent under its band, so leftover cents cannot lift it.
- The final table keeps the December 23 ratios.

| Place | 64,470.00 pool: paid | under this rule |
| ----- | -------------------- | --------------- |
| 1     | 6,401.87             | 7,040.12        |
| 2     | 4,770.78             | 5,247.86        |
| 9     | 1,347.42             | 1,482.81        |
| 10    | 1,224.93             | 928.37          |
| 28    | 535.10               | 354.59          |
| 55    | 315.90               | 186.96          |
| 109   | 180.46 (last)        | 103.15          |
| 208   | none                 | 58.02 (last)    |

An MTT with nobody registered now shows "Payouts Set By Final Field" in place of the schedule's nine-place preset, which advertised 30% to first.

**Checked.** Private PostgreSQL 16, installed over the exact production bodies: 141 fields sum to exactly 100.00 with no place above the one before it; 42,300 ladders priced to the cent, none out of order; the entry close books the new ladder for a new event and the old one, byte for byte, for an event before the cutoff and for a satellite; a ten-entry mystery bounty still pays 50/30/20; a second install refuses.

**Limits.** The ladder shown during late registration refreshes on each registration, not on each rebuy, so it can lag until the next entry or the close. The close always counts every rebuy.
