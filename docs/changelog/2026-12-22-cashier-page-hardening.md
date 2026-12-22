# 2026-12-22: the Cashier page quoted figures, filters and receipts it no longer had

An audit of `src/pages/CashierTradePage.tsx` found eight faults. No path was found that paid twice,
lost chips, or sent to a hidden player. All eight are fixed in the page itself, with no migration.

Every test named below is in `tests/unit/cashier-trade-launch-audit.test.tsx`, in the describe block
dated 2026-12-22, unless another file is named. Each was run against the old page and failed there
before the fix was put back.

## 1. Balances stayed old after a redeem, a take-back, an approval or a Club Bank visit

- **What broke:** a player with 0 chips redeemed a 100 chip ticket, and the page still said 0. Send
  Ticket then refused a 10 chip ticket with "Insufficient Chips". After an approved chip request the
  Agent Wallet kept its old figure.
- **Why:** a balance event used to reload the whole page. That was removed so background events could
  not move the working roster, and the viewer's own balances were lost with it. A comment still said
  the event "is already wired to reload this page".
- **Change:** `loadMyWallets` reads only the viewer's own player and agent wallet, on any balance event
  for them and when a hidden tab returns. It never reads the roster. The read that started last wins,
  so a slow older answer cannot repaint a newer balance (`isNewestRead`).
- **Tests:** "reads a redeemed ticket back into the player wallet", "shows the agent wallet an approved
  chip request left", "reads the viewer own wallets when any cashier dialog announces a move", "an older
  wallet read that answers late never repaints the newer balance" (this one was also seen to fail with
  only the ordering check removed).

## 2. "Chip Request Sent" when nothing was sent

- **What broke:** when the answer to a chip request was lost, its retry key was kept with no expiry. The
  same request made later got the old receipt back, and the page called it sent.
- **Why:** the server marks that answer `replayed: true` and the page did not read it.
- **Change:** a replay says "That Request Was Already Sent Earlier. No New Request Was Filed", retires
  the key, refreshes the list and leaves the form open. The next tap files a new request.
- **Test:** "never calls a replayed chip request a new one, and lets the player ask again".

## 3. A saved filter could hide everything while the picker read "All"

- **What broke:** an agent's saved history player who later left the downline emptied the history on
  every visit, while the picker showed "Whole Downline". A saved role nobody holds did the same to the
  roster under "All Roles".
- **Why:** a saved choice was used without checking that it was still one of the choices.
- **Change:** a saved choice is used only while the roster still has it. Absence is believed only from a
  complete roster, and stays believed while that roster is read again page by page. The saved value is
  never rewritten (`tests/unit/pagePreferenceBindings.test.ts` forbids that).
- **Tests:** "ignores a saved history player who left the downline", "ignores a saved role filter nobody
  holds, also while the roster is read again by page". "keeps a saved history player who is still in the
  downline" is a guard and passes on both versions.
- **Pin moved:** `tests/the-cashier-transaction-history.law.test.ts` pinned the unchecked value being sent.

## 4. Zeros printed for figures that had not been read

- **What broke:** with Tools open, "Club Chips" and "Downline Holdings" printed 0 while loading and after
  a failed load.
- **Why:** the balance started at 0 instead of unknown, and totals were added up from an empty or partly
  loaded roster.
- **Change:** the balance starts unknown and prints "--". Roster totals print only from a complete roster.
  A ticket that would spend an unread wallet says "Selected Wallet Could Not Be Verified".
- **Tests:** "prints no balance and no roster total while they are unread or the load failed", "treats an
  unread player wallet as unknown when a ticket would spend it".

## 5. Cash Out Requests ignored the keyboard

- **What broke:** Escape did nothing, Tab walked the page behind the dialog, the page still scrolled, and
  focus was not returned. "Transfer Between My Wallets" returned focus to the wrong button.
- **Why:** the dialog was added on 2026-10-23 without joining the page's shared dialog handling. The test
  counted five handled dialogs and could not notice a sixth.
- **Change:** it now uses the same handling, and losing the management role releases the scroll lock. Both
  buttons get their focus back. Tab also returns to the dialog when the focused key leaves the screen.
- **Tests:** "traps focus in the Cash Out Requests dialog", "returns focus to Transfer Between My Wallets".
  `tests/cashier-casino-realism-phase2.test.ts` now requires every dialog on the page to be handled.

### Closing it while a decision was in flight

- **What broke:** Escape, a backdrop tap or Close could shut the dialog while an approval, a decline or a
  Notice Board send was still waiting. The decision kept its own operation key, so chips were safe, but
  the operator never saw how it ended.
- **Why:** `AgentCashoutPanel` knew a decision was in flight and had no way to tell the dialog around it.
- **Change:** the panel reports it through `onBusyChange` and takes its Close away meanwhile. The Cashier
  refuses Escape and the backdrop until the outcome is shown. A panel that leaves the screen reports
  itself free, so the next visit is never stuck. The member record and Agent Team pages show the panel
  in the page, pass neither prop and behave as before.
- **Tests:** "refuses Escape, backdrop and Close while a cash out decision is in flight" (settles and
  fails). In `tests/components/cashout-own-event-acknowledgment.test.tsx`: "reports a decision as in
  flight and offers no Close until its outcome is known", "is no longer busy to its host when it leaves
  the screen mid-decision".

## 6. Whole-club totals over a searched list

- **What broke:** searching one name listed that player's rows under totals for the whole club.
- **Why:** `fn_cashier_history_summary` takes no search.
- **Change:** while a search is on, the totals are neither read nor shown.
- **Test:** "shows no whole-club total over a searched list, and brings it back when the search clears".

## 7. "No Ledger Entries Match" before the older entries were checked

- **What broke:** In and Out only filter the entries already loaded, but the empty message spoke for the
  whole history.
- **Why:** the message did not consider that older pages remained.
- **Change:** it says "None In The Entries Loaded So Far. Load Older Entries To Keep Looking."
- **Test:** "says only the loaded entries were checked while older pages remain".

## 8. Two explanations printed on the page

- **What broke:** who receives a chip request, and how the daily ticket limit works, were printed as text.
- **Why:** they were written before, or without, the rule that explanations live behind a "?".
- **Change:** both are behind the existing `DataHelpTip`. The 50 chip promo limit, errors and money
  warnings stay visible.
- **Test:** "keeps the request and ticket limit explanations behind the question mark".

## Removed

`cancelTicketWithReason` in `src/services/CashierTicketBook.ts` had no caller; the page has its own. So
had these styles: `heroContent`, `securityLine`, `checkbox`, `checkboxOn`, `selectedContext`,
`modeToolbar`, `rosterPortrait`, `walletRowValue`, `ticketLimitNote`. `modeToggle` is also unused but a
law test pins it, so it stays. `walletDialog` and `frameBalance` are used by other files.
