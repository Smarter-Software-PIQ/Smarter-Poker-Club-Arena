# The classic cashier and cash-out approvals are one tap (2026-12-31)

## The ruling

Dan, 2026-12-31 (CLAUDE.md 10.91): "TRANSACTIONS SHOULD BE INSTANT AND NOT HAVE
ALL THE EXTRA STEPS, OR RELEASE BUTTONS! THEY NEED TO AUTO SEND, AUTO TAKE BACK
NO EXTRA STEPS OR BULLSHIT". `2026-12-31-a-chip-move-is-one-tap.md` removed the
steps from Claim Back. He then ordered the remaining confirmation steps removed.
This change removes three.

## What was removed

### 1. Classic cashier, Send of 10,000 or more (`src/pages/CashierPage.tsx`)

The Send tab's "Confirm Send" control opened a "Protected Transfer / Confirm
Transfer" dialog when the amount was 10,000 or more, and sent only after a
second "Confirm Send" inside it. Below 10,000 it already sent in one tap.

Removed with it, because nothing else used them: the `sendConfirm` state and
its resets, the dialog's focus trap and scroll lock (launch audit 2026-10-09,
P-05), the `override` argument of `handleAction` and its "The Amount Changed.
Confirm The Send Again" check (regression review 2026-10-10, G-01), the
`ClubPageSection` import, the `.modalOverlay`, `.consoleDialog`, `.subTitle`
and `.wordRow` rules of `CashierPage.module.css`, and the `.arena-transfer-*`
rules of `ArenaWorkspace.css`.

Why it existed: the code comments call it a confirmation "for high-value
transfers". The git history in this checkout does not show who ordered it or
when. The `override` argument existed only because of the dialog: a realtime
refresh between opening the dialog and confirming could change the amount or
the recipient, so the dialog handed back what it had shown. With one tap there
is no such gap; the amount, recipient and destination wallet are read once, at
the tap.

### 2. Classic cashier, cash-out of 10,000 or more

A cash-out request of 10,000 or more stopped on an "Escrow Verification" panel
("Security Verification Required") and submitted only after "Confirm Secure
Cashout". The panel performed no verification of its own: an earlier comment
records that it once printed hardcoded "AML Check Passed" ticks, which were
replaced with a plain description of the hold. Its confirm handler
(`processHighValueCashout`) repeated the receipt recovery and club-balance
check that the first tap had already run, then called the same `submitCashout`.

Removed: the `cashoutConfirm` state, the panel, `processHighValueCashout`,
`highValueCashoutBusy` and the page's import of `confirmCashoutOperation`
(the service function itself is untouched).

### 3. Agent dashboard, approve or decline a cash-out (`src/pages/AgentDashboardPage.tsx`)

Approve and Deny each asked "Approve X's Cash-Out Of N Chips?" or "Decline ...
And Return Them?" through `confirmDialog` before running. `AgentCashoutPanel`
has decided the same requests in one tap all along. The question and the
`confirmDialog` import are removed; nothing else on the page changed.

## What stays

- The duplicate-send failsafe (owner order 2026-12-29):
  `confirmDuplicateCashierSend` and its nudge still run inside the send path.
- Every check in `handleAction`: the amount is parsed on its spelling ("1e9" is
  refused), the agent wallet balance, the authority epoch, the settlement lock,
  the durable wallet operation journal (`reserveCashierWalletOperation`), and
  the ten minute Claim Back window on the send.
- For a cash-out: the one captured start, receipt recovery before any new
  money, the per-club balance check, the settlement lock and the server's own
  refusals. They run on the one tap for every amount.
- For a cash-out decision: the frozen scoped row, `isCurrent`, the prepared
  durable operation, `recoverCashoutOperation` before `runCashoutOperation`,
  the uncertain-outcome receipt check, and every RPC argument.
- Confirmations on moves that cannot be undone (diamond gifts, a bankroll
  surrender), per CLAUDE.md 10.91 rule 4. None of the three removed steps
  guarded such a move: a send has Claim Back, a cash-out request is a hold an
  agent reviews, and a declined cash-out returns the chips.

## Tests

- `tests/unit/cashier-classic-launch-audit.test.tsx`: P-05 now pins that a Send
  of 10,000 and of 25,000.50 reaches `fn_agent_wallet_send` after one tap with
  no dialog in the document, and that the source carries no high-value step;
  the two cases that drove the dialog (a membership event closing it, the
  confirm re-reading the field) now pin the same protection on the one tap.
- `tests/components/cashier-cashout-generations.test.tsx`: the four cases that
  pressed "Confirm Secure Cashout" now pin one-tap submission of 10,000 and
  15,000.50, recovery of a request completed elsewhere, and no payment through
  a now-low balance.
- `tests/components/agent-dashboard-tells-the-truth.test.tsx`: Approve and Deny
  each run their prepared operation in one tap with `confirmDialog` never
  called.
- `tests/cashier-club-arena-console.law.test.ts` (and
  `docs/laws.d/cashier-club-arena-console.md`): the case that pinned the
  transfer review dialog now pins its absence.
- `tests/e2e/css/moneyPopupCases.ts` and its fixture: the
  `cashier-confirm-send` popup, a hand-built copy of the removed dialog, is
  removed from the measured list.
