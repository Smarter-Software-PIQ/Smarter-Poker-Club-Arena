# Claim Back follows the chips (2026-12-31)

## What happened

12:48:42 Chicago, KINGS CLUB. The owner sent 2,500 from his agent wallet to
WooWoo (a super agent). The send landed in WooWoo's **Agent Wallet**; he meant
the Player Wallet. Ledger: `chip_transactions` e981ee63, `agent_wallet_send`,
destination `agent_wallet`.

12:49:36. He opened Claim Back on the Cashier page. The form opened on
**Player Wallet**, which held 0. Because an owner claim may queue against
future chips, the claim was accepted and queued: `owner_wallet_claims`
2fa793b1, source `player_wallet`, requested 2,500, collected 0. The 2,500 sat
untouched in the Agent Wallet.

The next attempt was refused with "An Active Claim For 2,500 Is Already Open On
This Wallet". He released the claim at 12:51:14, re-sent 2,500 to the Player
Wallet at 12:51:57, and at 12:52:12 claimed 2,500 from the Agent Wallet, which
collected at once. Three tries for one undo. The ledger is whole: his agent
wallet ends at 168,611.65, which is 171,111.65 less the one intended send.

Had the queued claim still been open at 12:51:57, it would have collected the
corrected send straight back out of the Player Wallet within a minute.

## Root cause

`src/pages/CashierTradePage.tsx` set the claim source to `player_wallet` every
time a member was opened, without reading what the member held:

```ts
setMgmtClaimSource(personalClaim && !holdsPlayerWallet(myRole) ? 'agent_wallet' : 'player_wallet');
```

`src/components/wallet/WalletCashierModal.tsx` (the Club Bank cashier) did the
same with `setDestination('player_wallet')`. Neither form said that another
wallet of the same member held the chips, and the queue confirmation only said
"At Least 2,500 Will Be Collected From Future Available Chips".

Nothing regressed: the forms were written this way when owner claims could not
queue (a claim on an empty wallet was simply disabled). The queued owner claim
(December 11) made the same default able to open a live claim on the wrong
wallet.

## The fix

- `preferredClaimSource` and `fundedClaimAlternative` in
  `src/services/ownerWalletClaim.ts` are the one place that decides.
- Both forms open on the chip wallet that holds the chips once the balances
  are read. An unread wallet is never treated as empty, a promo wallet is
  never chosen automatically, and a wallet the viewer picks is never moved.
- When the selected wallet cannot cover the claim and another chip wallet of
  the member holds chips, the form says so ("WooWoo Holds 0 In The Player
  Wallet And 2,500 In The Agent Wallet.") with a one-tap "Claim From Agent
  Wallet", and the queue confirmation carries the same sentence.

## Pinned by

- `tests/claim-back-follows-the-chips.law.test.ts`
- `tests/unit/claim-back-follows-the-chips.test.ts`
- `tests/unit/cashier-trade-launch-audit.test.tsx` (the owner scenario, and two
  tests that pinned the old opening wallet, updated in this commit)

## Not changed

No chips were moved by this work and no database function changed. The send
form still opens an agent's destination on Agent Wallet.
