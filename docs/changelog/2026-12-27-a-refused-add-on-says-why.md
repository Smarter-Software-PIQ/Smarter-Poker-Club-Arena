# A refused add-on says why

## What was wrong

In the 100 Chip Mystery Bounty of December 26 the only person at the add-on
break was refused three times and each time read "Add-On Not Confirmed. Retry To
Check The Same Purchase." The database had answered plainly. That rule (promo
chips and entries over 50) was lifted the same night, but every other plain "no"
took the same path: not enough chips, already added on, no seat, period ended.

## Why

`processAddOn` recognised one refusal, the promo cap. Everything else was treated
as a lost reply, which is right for a lost reply and wrong for an answer.

## What changed

`tournamentAddOnRefusal` names the refusals that roll the purchase back and what
the player reads for each. They reach the popup by the route the promo refusal
already used, and the saved purchase is cleared so the next tap starts fresh.

A busy lock, a timeout or an unknown error is still unconfirmed. So is any
refusal while an earlier copy of the same purchase is unanswered, because that
copy may still go through. A person who asked in time and was told the period had
closed is still counted by TournamentAddOnPeopleMissed.
