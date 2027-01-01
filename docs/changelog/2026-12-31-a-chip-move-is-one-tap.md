# A chip move is one tap (2026-12-31)

## The ruling

Dan, after it took him three tries to take back a mistaken send: "TRANSACTIONS
SHOULD BE INSTANT AND NOT HAVE ALL THE EXTRA STEPS, OR RELEASE BUTTONS! THEY
NEED TO AUTO SEND, AUTO TAKE BACK NO EXTRA STEPS OR BULLSHIT".

The first fix the same day (`2026-12-31-claim-back-follows-the-chips.md`) made
the claim form open on the funded wallet. This change removes the steps.

## What a claim does now

One tap, decided by `planInstantClaim` in `src/services/ownerWalletClaim.ts`:

1. take what the chosen wallet holds;
2. take the rest from the member's other chip wallet (never a promo wallet,
   never for a claim from the viewer's own wallets);
3. chips nobody holds are not taken later unless the owner ticked "Also Take
   The Rest When Chips Return To Their ... Wallet". The box is off on every
   opening. If the server still leaves a remainder nobody asked for (the
   wallet paid out less than it showed), it is released in the same tap.

The viewer's own earlier waiting claim on the wallet no longer refuses the new
one. The form says "Your Waiting Claim For ... Is Replaced By This One", and
the tap releases the old claim and sends the new one once.

A send of the viewer's own to the selected member that is still inside its ten
minutes has its own button at the top of the form: "Take Back 2,500 Sent To
Their Agent Wallet". It reverses that send from the wallet it went into.

The send form says in words where the chips land when the one recipient holds
more than one wallet: "Goes Into WooWoo's Agent Wallet."

## What was removed

- "Yes, Claim And Queue Remainder" (Cashier page), "Yes, Claim It" and "Yes,
  Send It" (wallet cashier), "Yes, Pull And Queue" (union wallet), and the
  confirm dialog in front of Take Back on Agent Management.
- The "An Active Claim Is Already Open ... Release It Below" block on all
  three cashiers.
- The "Claim From Agent Wallet" button added that morning: the tap now takes
  from that wallet itself.

## Why the December 12 confirmation could go

It was added after six retries stacked 140.69 of waiting claims on one
player's wallet, which drained him later. Two things did that: claims could
stack (closed in the database on December 12, one open claim per wallet), and
a claim could leave a future auto-collect behind without the owner meaning it.
The second is now closed at the root: nothing waits unless the owner ticked
it, so there is nothing left for a confirmation to ask about.

## Also fixed

- Reopening Claim Back on the same member chose the wallet from the previous
  opening's balances (the read was keyed without the opening). Each opening is
  its own read.
- The union wallet's member Pull Back never read or showed the member's
  balances and always opened on Player Wallet.
- The wallet cashier's Claim tab stayed on Agent Wallet for co owners, admins
  and super agents without reading balances.

## Kept on purpose

- The duplicate-send failsafe (owner order 2026-12-29).
- Confirmations on moves that cannot be undone: diamond gifts and a bankroll
  surrender.
- The "Release" control inside the Pending And Recent Claims list. Nothing
  requires it any more; it is the only way to stop a claim the owner asked to
  wait.

## Not changed

No database function, no migration, nothing in the engine.
