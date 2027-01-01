# Five More Proofs Go On To The Body The Migrations Leave

January 1, 2027. Tests only. Nothing a player sees, and no chips, seats or Diamonds, changes.

An independent audit put back what each of the January 1 fixes replaced, as a later migration, and ran
the tests. Many stayed green. This closes what it found.

- **Proofs that stopped at their own migration.** The laws of #15599 (chips follow the Diamonds), #15628
  (app VIP month), #15631 (test clubs retire), #15632 and #15656 (alerts) and #15644 (private matches)
  installed the migration that made the fix and no later one. `tests/helpers/carryForward.ts` reads the
  functions out of that migration and goes on to what later migrations make of them.
- **A newer body needs its own file.** On the same day 20270101170500 gave the alert functions tables and
  helpers of their own. Played as bodies alone they called what was not there, caught the error and filed
  nothing, so sixteen alert cases went red although production was right. The alert proofs now install the
  four later files of the route whole (`tests/helpers/alertRouteToday.ts`): 20270101170500, 20270101185500,
  20270101190500 and 20270101193211. Every old expectation is kept. `carryForward` stops and names what is
  missing when the next such file comes.
- **A trigger that is taken off.** The Diamond register's replica guard (#15671) could be dropped by a
  later migration with every function unchanged. `carryTriggers` goes on through those too.
- **Spins switched off by an owner (#15677).** `fn_spin_owner_command` could go back to the lock order
  that deadlocks. Two sessions now run against it.
- **An hourly close that is withdrawn (#15489).** The required law read words. It now plays the race on
  PostgreSQL.
- **Three cases for #15599 that nothing played:** a card purchase that pays an older debt, the split a
  game shows against the split it paid, and the grants of a Plinko drop a bank paid. The last two
  are played on purpose, one game for each store that can pay, because the random play wins them by luck.
- **The page's promo part (#15629)** could be rounded to the nearest cent; a third of a cent now tells.

**A law that turned red by chance.** The random play of the Ruling 27 law compared the server with a
model that was wrong in one case: a spin that a disputed pack's Diamonds helped to pay for, where the
prize brings Diamonds back. The server takes the spent Diamonds off the pack when they leave the wallet,
which is right, and the model did it after the prize. Eight of ten long runs stopped there. With the
model put right, 32 runs of 2,400 steps agreed on every pack at every step. The fixture also lacked the
house wallet that pays when a host runs short.
