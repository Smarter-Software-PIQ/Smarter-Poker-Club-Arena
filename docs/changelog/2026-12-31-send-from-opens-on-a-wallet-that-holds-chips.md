# Send From opens on a wallet that holds chips

Owner ruling, December 31, 2026 (CLAUDE.md 10.91): a chip move is one tap, and a form never chooses a wallet
without reading balances.

## What was wrong

The Send Out form on the Cashier always opened with Send From on the Agent Wallet
(`useState<SendSource>('agent_wallet')` and four resets in `src/pages/CashierTradePage.tsx`), whatever it held. An
owner whose Agent Wallet was empty and whose Main Bank held chips was refused and had to switch wallet first. Send
Ticket had the same defect: it always opened on the Player Wallet, though a ticket is also paid from the Agent
Wallet.

## What changed

- `preferredSendSource(balances, fallback, allowed)` in `src/utils/cashierSendWallets.ts` chooses the opening
  wallet: the default stays when it holds chips or is unread (unread is unknown, never empty); when it is known to
  hold nothing, the allowed chip wallet holding the most. Never a promo wallet, never a wallet outside `allowed`.
  `sendSourceBalancesRead` says when the balances are read well enough to decide.
- Each opening of Send Out and Send Ticket settles its wallet once, when the viewer's own balances are read. A
  wallet the viewer picks by hand is never moved. A restored transfer and a refused transfer under review keep the
  wallet they were sent from.
- Which wallets a role may send from, the destination default, every RPC and its arguments are unchanged.

## Also

Five `react-hooks/exhaustive-deps` warnings in `CashierTradePage.tsx` are gone with no change to when any effect
runs: inputs an effect only reads are routed through a ref assigned during render, and the history cleanup advances
its counters through a function that takes the refs.

## Tests

`tests/unit/cashierSendWallets.preferredSendSource.test.ts` and seven cases in
`tests/unit/cashier-trade-launch-audit.test.tsx`.
