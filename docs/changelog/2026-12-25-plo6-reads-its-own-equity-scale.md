# PLO6 can read its own equity scale (plo6ReadsItsOwnEquityScale, default OFF)

The multiway value-bet bars of PLO6 were moved along a table of Hold'em and PLO4 flops. A new option, OFF, moves them along a table dealt from PLO6 hands. No decision changes while it is off. It is not graded: its changes are bets that become checks, and no PLO6 pricer may judge those yet.

The other borrowed number, the price from which PLO6 folds a second-nut flush to a river re-raise (`V84_MIN_CALL_PRICE`), stays. On PLO6 cards alone (Dec 5 to 21, 15 folds, all against Horses) the fold was right every time and a call would have cost 87.5 +/- 14.6 big blinds. PLO6 gets its own floor when 30 such spots are on record.
