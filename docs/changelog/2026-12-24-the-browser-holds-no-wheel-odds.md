# The browser holds no wheel odds

**Before.** The Diamond Spins pages showed no odds, but the published files still carried the weights of wheel contracts 4, 5 and 6, and the pages refused any contract 6 spin that arrived without its weights. So the server could not stop sending them, and returning the release to contract 6 would have put them back in every answer.

**Now.** The weights live with the tests only. The pages accept a spin of contracts 2 to 6 that the server has checked itself and that carries no odds, and still check the sealed seed, the prize and the payment. Receipts that carry their numbers, as the server sends them today, are walked as before.

**What was found on the way.** `src/utils/wheelPendingSpin.ts`, the last check before a spin is shown, also asked for the odds. Without this change a return to contract 6 with no odds sent would have refused every spin in the browser.

**Order.** This goes out first. The server change that strips the odds from contracts 1 to 6 waits until this is published and open tabs have refreshed, because an older bundle refuses a receipt without weights. The site now publishes `diamond-spins-client.json`, which says that it accepts them; the server change reads it from the live site and refuses to install without it. Whether open tabs have refreshed cannot be read from the database, so that part is held by a person.

**Not covered.** The Crash return formula of contracts 5 and 7 stays in the bundle: the pages use it to check a round that states its return.
