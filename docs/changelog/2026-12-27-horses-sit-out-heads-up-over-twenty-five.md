# Horses play heads-up up to 25 chips

**Orders.** Dan, December 27, 16:15 Chicago: "SHUT OFF ALL HORSES FROM PLAYING ANY HEADS UP MATCHES OVER 10 CHIPS UNTIL
THE FIXES FOR RICK ARE IN AND WORKING", at once. 17:10: "UNTIL FURTHER NOTICE. YOU CAN INCREASE IT TO 25 CHIPS, THATS THE
MAX A HORSE CAN PLAY". 17:11: "OFF THE 50 AND 100".

**Change.** Every horse takes a heads-up seat, a Play Again rematch included, through
`fn_seat_horse_in_seat_first_game`. It refuses (`horse_heads_up_limit`) when the game has two seats and its whole price
is over the limit. People still play each other at every price. If a person asks a horse for a rematch above the limit,
nobody is charged and no game is created.

**Two steps.** The limit of 10 was installed directly at 16:21:38 with the documented one-transaction override, because
the owner ordered it at once and the next merge window was 19:10. (A first attempt that also created a settings table was
refused by the live-table guard and applied nothing; the table was not needed.) The limit of 25 was
installed the same way just after 17:29, on his order to "JUST CHANGE THE SETTING IN THE SUPABASE". Migration
20261227222123 carries the identical door.

**Waiting horse.** One horse was alone in "NLH Heads-Up 50" (aed2a698). Its 50.00 was returned through
`fn_ca_unregister_tournament_player_exact` (47.50 entry and 2.50 fee), after a rolled-back proof. A PLO4 Heads-Up 100
that had started 18 seconds before the block was left to finish.

**Lifting it.** On the owner's word, delete the first IF block of the door and
`tests/horses-sit-out-heads-up-over-twenty-five.law.test.ts` in one pull request.

**Lifted (December 28, 2026).** Dan, 11:12 Chicago: "ENABLE HORSES TO PLAY THE 50 AND 100 SPINS AND HEADS UP SIT N GO'S
AGAIN. WE TURNED THIS OFF YESTERDAY, ALLOW ALL HORSES THE ABILITY TO PLAY THIS AGAIN". Migration `20261228171800`
removes the `horse_heads_up_limit` IF block from `fn_seat_horse_in_seat_first_game` and deletes the temporary law test
and its `docs/laws.d` entry. (50 and 100 3-seat Spins were never blocked by the two-seat limit.)
