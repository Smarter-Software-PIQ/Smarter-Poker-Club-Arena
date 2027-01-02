# The Schema List Names Public Functions Only

**Seen.** Schema Integrity Audit failed on January 2: the list of database functions the app may call named `fn_leaderboard_tournament_hands`, which production does not offer.

**Why it broke.** The function is real and the leaderboards use it, but it lives in `smarter_private`, where no browser can call it. #15310 listed it beside its public neighbour. Nothing in the app calls it, so nothing was broken for players.

**Now.** The name is off the list, and `a-dropped-name-leaves-the-schema-contract` refuses a pull request that lists a function that is private only.
