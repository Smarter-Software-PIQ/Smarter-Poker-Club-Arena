# The wallet cashier: a claim and a send are one tap

Date: 2026-12-31

Owner ruling (Dan, 2026-12-31): "TRANSACTIONS SHOULD BE INSTANT AND NOT HAVE ALL
THE EXTRA STEPS, OR RELEASE BUTTONS! THEY NEED TO AUTO SEND, AUTO TAKE BACK NO
EXTRA STEPS OR BULLSHIT".

## What happened

An owner sent 2,500 chips into a super agent's Agent Wallet by mistake and opened
Claim Back. The form sat on the member's empty Player Wallet, the owner claim was
queued against that empty wallet, and the next attempt was refused because an
active claim was already open on the wallet. It took three tries. On 2026-12-11
queued claims had stacked on one player and drained him later.

## Why it broke, in `src/components/wallet/WalletCashierModal.tsx`

1. Every claim went through a second "Yes, Claim It" step, and a send of a
   quarter of the wallet through "Yes, Send It".
2. An owner claim for more than the wallet held queued the rest against future
   chips by default.
3. An open claim of the owner's own disabled the button until it was released by
   hand.
4. The balances read for the chosen holder were never cleared, so a reopened
   form could choose its wallet from the previous opening.
5. A co-owner's or admin's claim never read the holder's wallets and stayed on
   the wallet the form opened on.

## What changed

- One tap sends and one tap claims. The confirm state, its box and its labels are
  removed, and `claimNeedsConfirm` is retired from `cashierModes.ts`. The
  duplicate-send failsafe of 2026-12-29 is unchanged.
- A claim is planned with `planInstantClaim` (the same helper the Cashier page
  uses): what the chosen wallet holds, then the rest from the member's other chip
  wallet. A claim from the viewer's own wallets stays on the one named wallet.
  Promo wallets are never crossed into.
- Nothing waits unless the owner ticks "Also Take The Rest When Chips Return To
  Their (Wallet)". It is off by default and owner only. A remainder the server
  leaves outstanding that was not asked for is released in the same tap with
  `fn_cancel_owner_wallet_claim`.
- An `open_claim_exists` answer for the viewer's own earlier claim releases that
  claim and sends this one again, once. The form says the earlier claim is
  replaced; it no longer disables the button.
- Each opening of the cashier has its own read key. The read is dropped when the
  cashier opens and when the holder changes.
- Every claim on the form reads the holder's wallets, so a co-owner's and an
  admin's claim also opens on the wallet that holds the chips. Only an owner can
  leave a claim waiting.

## Tests

`tests/cashier-c2-wallet-modal.test.tsx`, `tests/unit/cashierModes.test.ts`,
`tests/components/cashier-dialogs-launch-audit.test.tsx` and the wallet cashier
assertions of `tests/owner-wallet-claim-single-open-per-wallet.law.test.ts`.
