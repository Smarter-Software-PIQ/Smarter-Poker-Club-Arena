# A game that never filled is called off, not waited for

Run 53332217293 proved a borrowed Horse in a live Sit & Go, then failed on its last game. The owner's close answered
`players_registered`, and the clean-up waited eleven minutes for a game that could not start.

**Cause.** An owner may close only an event nobody is in (`fn_close_managed_game`). The case, its mock and the clean-up all
assumed that closing refunds whoever is registered.

**Fix.** The player leaves through `fn_unregister_from_tournament`, the app's own door, and is paid back. Then the owner
closes the empty game. The clean-up does the same for the certificate's players, and names an event it can neither call off
nor see started after two minutes instead of ten. The mock refuses a close while somebody is registered.

**Product gap, not changed here.** An owner has no way to cancel a chip event once somebody has entered it.
