# Chip moves are one tap: second pass, why each one broke, and what now holds it

Owner order, December 31, 2026: finish every open item from the Claim Back incident, then go back through each
fix, say why it broke, and harden it.

## What this change adds

| Item                                       | Why it was broken                                                                                                                                                                  | Root fix                                                                                                                                       | What holds it                                                                                                                 |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Classic cashier send of 10,000 or more     | A "Protected Transfer" dialog stood between the tap and the send. It checked nothing the send itself does not check.                                                               | Dialog removed; the Send button sends.                                                                                                         | `tests/a-chip-move-is-one-tap.law.test.ts` bans the dialog's labels in `src`.                                                 |
| Classic cashier cash-out of 10,000 or more | An "Escrow Verification" screen asked for a second tap. Its own comment said no identity or escrow check ran there.                                                                | Screen removed; the tap submits the request.                                                                                                   | Same law; `tests/components/cashier-cashout-generations.test.tsx`.                                                            |
| Agent dashboard cash-out Approve and Deny  | A yes or no question sat in front of an action that a decline already reverses.                                                                                                    | Question removed.                                                                                                                              | `tests/components/agent-dashboard-tells-the-truth.test.tsx`.                                                                  |
| Send From on the trade cashier             | The form opened on a fixed wallet per role, so an owner with an empty Agent Wallet opened on a wallet that could not pay. Same cause as the Claim Back incident, on the send side. | `preferredSendSource` settles each opening once on a chip wallet that holds chips. A hand pick is never moved. Promo wallets are never chosen. | `tests/unit/cashierSendWallets.preferredSendSource.test.ts`, seven cases in `tests/unit/cashier-trade-launch-audit.test.tsx`. |
| Union Pull Back balance read               | The search matched alias, username and player number together and could read another member's wallets when names overlapped.                                                       | Reads by player number first, then username, then display name.                                                                                | `tests/union-wallet-modal.test.tsx`.                                                                                          |
| Retired step labels                        | Each removal was pinned only in its own file, so a new form could bring a step back.                                                                                               | One law over all of `src`.                                                                                                                     | `tests/a-chip-move-is-one-tap.law.test.ts`, `docs/laws.d/a-chip-move-is-one-tap.md`.                                          |
| Live cashier proof                         | The production cashier spec never looked at which wallet a claim opens on.                                                                                                         | A no-money check that the picker does not rest on an empty chip wallet while the other holds chips, and that no "Yes, ..." button exists.      | `tests/e2e/production-cashier.spec.ts`.                                                                                       |
| Hook warnings in `CashierTradePage.tsx`    | Five effects read values their dependency lists did not name.                                                                                                                      | Inputs routed through refs assigned in render; timing unchanged.                                                                               | The changed-file lint ratchet.                                                                                                |

## Kept on purpose

- The duplicate-send check of December 29 (same amount to the same member twice in a row).
- Confirmations on moves that cannot be taken back (diamond gifts, bankroll surrender).
- Every balance check, settlement lock, journal and authority check on the server and in the client.

## Not built

- Expiry of waiting claims and a notice to the member. Both are changes inside money and notification paths in the
  database. Production holds no open owner claims, a claim now waits only when the owner ticks the box, and sends
  do not notify the member either.
- A count of waiting claims on the Cashier icon, for the same reason: there is nothing to count.
