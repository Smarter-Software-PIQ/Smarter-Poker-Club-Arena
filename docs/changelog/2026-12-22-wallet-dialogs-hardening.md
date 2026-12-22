# Wallet Dialogs Hardening (2026-12-22)

A read-through of every wallet dialog found the client defects below. Each was fixed on the line that caused it, with a test that was run against the old source and failed there. Unless another file is named, the tests are in `tests/components/wallet-dialogs-hardening.test.tsx`.

## 1. A lost mint answer could burn the diamonds twice

- **Broke:** mint, lose the response, close, reopen, mint again: the second press carried a new key, so the server treated it as a new mint. Nothing on screen said the first one might have landed, because the toast door silences connection errors.
- **Why:** the key was a ref inside `ChipMintModal` and died with the sheet.
- **Change:** `ChipMintRecovery` keeps one key per account, treasury and amount on the device, written before the request, held in memory when storage is refused, kept across sign-out, and retired only by a settled answer. A refusal does not retire a key whose earlier attempt went unanswered. The sheet names the unanswered amount, re-reads the balance, allows that amount to be asked for again even when the balance is already spent, and says when a mint had already gone through.
- **Test:** `tests/components/chip-mint-key-outlives-the-sheet.test.tsx`. The key pins in `money-rules-live-in-the-database`, `finalSweep20260908` and `clearUserCaches` moved with it.

## 2. Rake Treasury, Send Out opened on 0.00 and refused every send

- **Why:** `CashierMyWallets` passed `balance: 0`, on a comment that the wallet reads its own balance. It never does.
- **Change:** the row's figure is carried through. An unread union figure is passed as null, printed as unavailable, and left to the server's own check instead of being capped at 0.
- **Test:** "a union wallet opens on the balance its row showed" (2 cases).

## 3. A send that moved nothing said "Sent"

- **Why:** the server answers an identical send inside 20 seconds with success and `duplicate_suppressed`. The client did not read the flag.
- **Change:** the sheet stays open and says nothing moved. The server rule is unchanged.
- **Test:** "a send the server suppressed is not reported as sent".

## 5. Union sends were capped by the wrong wallet

- **Why:** the cap and the "Would Hold" line always used the open wallet, but Promo always spends the union promo wallet and the jackpot desk spends the union bank.
- **Change:** `unionSendSource` names the wallet a send spends. The cap and projection apply only when that is the open wallet.
- **Test:** "a union send is measured against the wallet it spends".

## 6. Union Diamonds could only be refused

- **Why:** `fn_union_send_to_member` stopped accepting diamonds on 2026-09-07 (only the Mint issues them) and the button stayed. An older test pinned it against a mocked success.
- **Change:** the button is gone and that test now requires its absence.
- **Test:** "offers only the kinds fn_union_send_to_member accepts" reads the accepted kinds from the newest SQL.

## 7. One failed Load More erased the Player Wallet

- **Why:** every read shared one error flag that hid the whole statement. Past the first page, balance events were also ignored.
- **Change:** a later failure keeps what was read and offers Retry, a first failure offers Retry, and a refresh puts the newest page in front of the pages already loaded.
- **Test:** "a later read that fails leaves the player statement standing" (3 cases).

## 8. A failed read said "Nothing To Claim Back"

- **Why:** the Trade page got this fix earlier and the cashier dialog did not.
- **Change:** the failure is named, with Retry.
- **Test:** "a failed read of recent sends is not an empty list".

## 9. A standalone club's BBJ Backup row opened a union panel

- **Why:** `DynamicWallet` wired the club row to the union handler, whose transfer looks a pool up by union.
- **Change:** the row opens the club's own jackpot page.
- **Test:** "a standalone club opens its own jackpot, never a union panel".

## 10. An unread Spin Reserve said it was empty

- **Change:** loading, failed (with Retry) and empty are three states.
- **Test:** "an unread Spin Reserve is not an empty one".

## 11. Explanations printed on the dialogs

- **Change:** the union send, Spin Reserve, diamond transfer and own-wallet claim notes sit behind the existing "?". Limits, refusals and money-outcome warnings stay on screen.
- **Test:** "explanations stay behind the question mark" (the Spin Reserve note is not covered by a case).

## 12. The union dashboard opened wallets on a balance nobody read

- **Broke:** an unread wallet column or jackpot pool opened as 0, so the wallet refused every send. The BBJ Pool tile also printed that 0 as a balance.
- **Why:** all six openers in `UnionDashboardPage` passed `value || 0` or `?? 0`, because the wallet did not accept "unknown" until fix 2.
- **Change:** unread is passed as null at every opener, the BBJ Pool and Spins Treasury tiles print a dash for it, and a real zero stays 0. `CashierMyWallets` is the only other opener and already passes null (fix 2).
- **Test:** `tests/a-wallet-row-opens-something-or-is-a-readout.test.tsx`, the two dashboard cases.

## 13. Wallet rows that looked like buttons and did nothing

- **Broke:** on the classic Cashier and Club Financials the Rake Treasury and Spins Treasury rows could be tapped and focused, and nothing happened.
- **Why:** `DynamicWallet` wrapped every optional handler in an arrow, so a row always had one even when the page passed none.
- **Change:** a row is a control only when the page passes its handler; otherwise it is a plain readout. Neither page has a matching view to open.
- **Test:** the same file, the three row cases.

## 14. Two question marks stood alone

- **Broke:** 393px screenshots of fix 11 showed the "?" on the agent claim tab and the Send Diamonds form with no label beside it.
- **Change:** both use the labelled line the Promo Chip Rules "?" already uses.
- **Test:** the label checks in "explanations stay behind the question mark".
