# 2026-12-31: the union Pull Back and the agent Take Back are one tap

Owner ruling, Dan, 2026-12-31: "TRANSACTIONS SHOULD BE INSTANT AND NOT HAVE ALL
THE EXTRA STEPS, OR RELEASE BUTTONS! THEY NEED TO AUTO SEND, AUTO TAKE BACK NO
EXTRA STEPS OR BULLSHIT".

This is the Union Wallet and Agent Network half of that ruling. The Cashier
page half is `claimToBank` in `src/pages/CashierTradePage.tsx`; both read the
shared plan in `src/services/ownerWalletClaim.ts`.

## What was wrong in the Union Wallet (`UnionWalletModal.tsx`)

- The member Pull Back sheet opened on Player Wallet on every opening
  (`useState('player_wallet')`, and `setClaimSource('player_wallet')` in
  `openSheet`) and never read what the member held. The picker printed wallet
  names only. The search answer carried the balances, and the mapping kept only
  whether an agent wallet existed. This is the same shape as the incident where
  2,500 sent to an Agent Wallet was claimed from an empty Player Wallet.
- A member pull had no shortfall information, so whatever the wallet did not
  hold was queued without being asked for.
- A club pull past the club's balance needed a second press ("Yes, Pull And
  Queue").
- An open claim of the owner's own disabled the plate and printed a blocking
  message that pointed at a Release button.

## What it does now

- Every opening of the pull sheet reads the member's wallets fresh through
  `fn_owner_claim_wallet_search` (the read a union owner is authorized for:
  `smarter_private.owner_claim_authorized(club, union, caller)`), prints each
  balance in the picker ("Agent Wallet: 2,500.00") and opens on the wallet that
  holds the chips (`preferredClaimSource`). A wallet the owner picks is not
  moved afterwards.
- One tap. A member pull takes what the chosen wallet holds, then the rest from
  the member's other chip wallet (`planInstantClaim`); promo wallets are never
  crossed into. Each wallet is its own audited call under its own durable
  operation id.
- A remainder waits only when the owner ticks "Also Take The Rest When Chips
  Return To Their <Wallet>" (off by default, shown only when there is a rest).
  Any other remainder the server leaves open is released in the same tap with
  `fn_cancel_owner_wallet_claim`.
- A club pull is one tap and takes what that one club wallet holds; the same
  tick box is the only way a club remainder waits. A club's bank and promo
  wallet are never crossed.
- An earlier waiting claim of the owner's own on the same wallet is replaced:
  on `open_claim_exists` with `existing_actor_is_caller`, the old claim is
  released and the pull is sent again once. Another owner's claim still
  refuses.
- The duplicate failsafe (`confirmDuplicateScopedMovement`, owner order of
  2026-12-29) is unchanged.

When the balance read fails, the sheet says so with a Retry, and a tap still
takes what the chosen wallet holds now and leaves nothing waiting.

## Agent Network (`AgentManagementPage.tsx`)

"Take Back" on a recent send no longer opens a confirmation dialog. The row
already names the chips and the member. The retry identity and the authority
checks are unchanged.

## Tests

- `tests/union-wallet-modal.test.tsx`: the four cases that pinned a queued
  remainder now pin its release in the same tap; the case that pinned the
  blocked plate now pins the replacement message and an enabled plate; new
  cases for the wallet the sheet opens on, the cross-wallet pull, the tick box,
  the replacement resend, another owner's claim, the fresh read per opening and
  the one-tap club pull.
- `tests/components/agent-management-authority-revocation.test.tsx`: the
  dialog mock now answers No, so a confirmation put back in front of a
  take-back fails three cases.
- `tests/owner-wallet-claim-single-open-per-wallet.law.test.ts`: the Union
  Wallet assertions moved into a case of their own and gained the one-tap pins.
