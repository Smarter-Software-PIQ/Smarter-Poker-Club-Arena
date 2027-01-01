# An Owner's Guarantee Is The Figure He Typed

**What was wrong.** A club owner who put a 1,000 guarantee on a recurring tournament would have had 500 put on the board, in the prize and in the name. A one-time tournament kept the full figure.

**Why.** On November 1 Dan ordered the guarantees on the two house boards, Midway and the Diamond Arena, cut in half. The engine applied the cut to every club's recurring events.

**Who it reached.** No standalone club had an event from a recurring tournament with a guarantee in the 14 days to December 31, so nobody was short.

**Fix.** The cut reads the two house boards only. Their guarantees do not change. It takes effect when the engine next deploys.

**Cannot come back.** `TournamentGuaranteePolicy.law.test.ts` and `theDiamondArenaRunsTheMidwaySchedule.test.ts`, which required the halved figure before.
