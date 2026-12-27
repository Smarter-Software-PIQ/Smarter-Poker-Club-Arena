# Horses sit out heads-up matches over 10 chips

**Order.** Dan, December 27, 16:15 Chicago: "SHUT OFF ALL HORSES FROM PLAYING ANY HEADS UP MATCHES OVER 10 CHIPS UNTIL
THE FIXES FOR RICK ARE IN AND WORKING", then "MAKE THAT HAPPEN NOW! NOT IN AN HOUR, BUT NOW".

**Change.** Every horse takes a heads-up seat, a Play Again rematch included, through
`fn_seat_horse_in_seat_first_game`. It now refuses (`horse_heads_up_limit`) when the game has two seats and its whole
price is over 10: the 20, 25, 50 and 100 matches. The 1, 2, 5 and 10 matches are unchanged, and people still play each
other at every price. If a person asks for a rematch above 10 against a horse, nobody is charged and no game is created.

**Installed directly.** At 16:21:38 Chicago, with the documented one-transaction override, because the owner ordered it at
once and the next merge window was 19:10. A first attempt that also created a settings table was refused by the
live-table guard and applied nothing; the table was not needed and was dropped from the change. Migration
20261227222123 carries the identical door.

**Waiting horse.** One horse was alone in "NLH Heads-Up 50" (aed2a698). Its 50.00 was returned through
`fn_ca_unregister_tournament_player_exact` (47.50 entry and 2.50 fee), after a rolled-back proof. A PLO4 Heads-Up 100
that had started 18 seconds before the block was left to finish.

**Lifting it.** When the heads-up fixes for Rick0461 are live and proven, delete the first IF block of the door and
`tests/horses-sit-out-heads-up-over-ten.law.test.ts` in one pull request.
