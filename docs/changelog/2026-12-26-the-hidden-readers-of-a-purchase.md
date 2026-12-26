# The hidden readers of a purchase are named (December 26, 2026)

**Why the December 25 add-ons slowed.** `20261226023818` changed the words of one promo message. A trigger writes that message inside the add-on that pays off a promo, and the new words read a player's whole ledger. The hot path guard follows calls from named functions and never follows a trigger, so it passed.

**What changes.** `tests/a-purchase-names-every-ledger-reader-behind-its-triggers.law.test.ts` starts at each trigger a chip charge fires, walks every call, and lists per trigger the functions that read a table that grows with play. A new one fails the build. Replayed on the migrations up to `20261226023817` it is quiet; with `20261226023818` it names `fn_ca_net_deposits` behind `fn_ca_promo_grant_notice`.

**Also.** `aLateReplyIsAskedForAgain.network.test.ts` runs the ask-again rule over real sockets and a real clock: a held hand save is answered by its copy in about a second.

**Raced, outside this repository.** The hand save functions exactly as production holds them, on a throwaway PostgreSQL 16 with the settlement leaves stubbed: 80 hands, three copies of the retain and three of the commit at once. 80 chip moves, 80 hand rows, every extra copy answered `replay: true`.
