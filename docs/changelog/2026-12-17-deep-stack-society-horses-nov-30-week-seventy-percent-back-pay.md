# Deep Stack Society Horses Paid The 70% Difference For The Week Of Nov 30

## What Happened
The horse 70% rakeback fix (20261202231328) took effect on Dec 2 at 10:12 PM Chicago. The weekly payout for Nov 30 to Dec 6, sent Dec 7, still priced the rake that 22 Deep Stack Society horses earned before the fix at the volume ladder, so they were paid 20.67% to 67.56% instead of 70%. Every other horse that week was paid 70%.

## What Was Paid
On the owner's order of Dec 17 ("Pay the horses"), migration 20261217191222 credits each of the 22 horses the difference to 70% on that week's paid row, 2,315.25 in all, from the Deep Stack Society club bank into each horse's home wallet. Each credit carries a settled 10.9 adjustment, one settlement journal leg and one wallet receipt, and the whole settlement one resolved financial alert.

## What Is Left
Nothing. The closed weeks of Nov 2 to Nov 23 were paid by 20261203060615, and every week from Dec 7 on is paid at 70% by the weekly round.

## Refused at install, fixed in place (2026-12-17, 5:27 PM CST)

The first install was refused with nothing paid: `ERROR 57014: canceling statement due to statement timeout` at the
read-back of each horse's journal leg. That read named the key and six columns; production's planner chose the Deep Stack
Society bank's outbound index (`idx_chip_ledger_treasury_out_by_club`) and filtered its whole history instead of using the
key's unique index, past the file's own 10 s limit. The read now takes the row by its key alone and checks the same six
columns in code, refusing with the horse's name if any differs. Nothing else changed: the owed amounts, the guards, the
payer, the receipts and the live proofs are the same.

Proof on production in one transaction that always rolls back (the file's own probe, same 2 s lock and 10 s statement
limits): "PROBE OK (rolled back): 22 horses paid 2315.25, bank 319399.93 -> 317084.68". Afterwards no adjustment, ledger
leg or bank movement remained.

