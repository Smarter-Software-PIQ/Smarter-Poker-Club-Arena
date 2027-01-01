# Unused 100 chip tickets become chips

Owner, 2027-01-01 13:21 Chicago: "convert 100 chip tickets, into regular chips."

The 100 chip Mystery Bounty became 25 chips the same day, and it was the last scheduled event that cost 100.
Satellite winners were holding 86 unused tickets, 8,600 chips, that no scheduled event would take.

- `20270101192732` adds one door, `fn_ca_pay_retired_value_ticket_in_chips`. It pays a ticket of the 100 chip
  Mystery Bounty to its holder from the ticket's own escrow, in the club it was won in, once, after its event
  closed. Every other satellite ticket keeps the October 29 rule and never becomes cash.
- The two conservation readings and the backed shortfall sweep no longer count such a ticket as a seat that
  arrived. Without that, the seven events behind these tickets would have raised false warnings.
- `20270101192734` pays every such ticket that is unused when it installs, all or nothing.

Satellites into the cancelled 100 chip event that were still running at install are paid through the same door
when they finish.

Proof: `scripts/ci/test-satellite-value-awards.py` runs the migration after a real funded satellite. It checks
the exact credit, a repeat call that pays nothing, a paid ticket refused at the entry door, and an unchanged
satellite receipt.
