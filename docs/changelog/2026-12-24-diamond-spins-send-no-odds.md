# Diamond Spins send no odds, under any contract

**Before.** Contract 7 sent no odds, but only for its own spins and only while it was live. A player's history and replays still carried the weights of every spin of contracts 1 to 6 (5,850 stored receipts), a return to contract 6 would have sent them with every state and spin again, an older Crash round stated the return it was priced at, and a player could read his own stored spin batches, weights included, straight from the table.

**Now.** Every receipt is stripped where it leaves the server. The server first draws the spin again from its revealed seed and says whether it matched. The states, Crash rounds and batch replies are stripped the same way, and the batch table and the lifetime averages are closed to browsers. The stored records are not changed, and owners and admins still see their own table.

**The way back works.** After the written rollback to contract 6, a player opens the wheel, spins, and plays and finishes all four games with no odds sent (`tests/sql/diamond-spins-send-no-odds.sql`; in a browser, `tests/e2e/css/diamond-spins-contract-7.spec.ts`).

**Order.** Installed only after the client in "The browser holds no wheel odds" is published and open tabs have refreshed. An older bundle refuses a receipt without weights, and one refused receipt empties that player's whole history. The migration reads `diamond-spins-client.json` from the live site and refuses to install without it. Open tabs cannot be read from the database: a person waits 24 hours after the client is published and checks that no older build is still reporting.
