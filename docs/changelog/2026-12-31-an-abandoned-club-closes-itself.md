# An abandoned club closes itself (2026-12-31)

**Owner order.** "Auto close a club after 7 days if they don't do anything, or nobody joins it."

**What was true.** Ten clubs had one member each, their owner. Each still held its 100,000 opening chips, and the engine built and cancelled a daily tournament for nobody. The oldest had done so for 48 days.

**The rule.** Seven days after it was created, a club closes when nobody but its owner has ever been in it, or when people are in it and nothing has ever happened: no seat, no entry, no chip moved. A club that has been played never closes this way, however quiet it gets. Unions, clubs in a union, the platform's own club and the platform owner's clubs are never candidates.

**How.** `smarter_private.close_abandoned_club` stops the games, cancels the unplayed events with receipts, returns the Spin seed and jackpot opening to the bank, takes the opening chips out of circulation, and closes the club through `fn_retire_settled_club`, the door an owner uses. If one chip does not add up, nothing changes and the club stays open. `close-abandoned-clubs` closes one club every ten minutes, 9 AM to noon Chicago in winter.

**Proof.** Three of the ten were closed on production inside one self-aborting block: exactly 100,000.00 retired each. The PostgreSQL test covers every reason a club stays open.
