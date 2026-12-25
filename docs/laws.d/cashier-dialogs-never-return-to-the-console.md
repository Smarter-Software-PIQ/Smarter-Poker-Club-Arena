# tests/cashier-dialogs-never-return-to-the-console.law.test.ts

Every Cashier and wallet dialog wears the Cashier's approved Actions layout (Dan, 2026-12-24): the vault header with its "?", the status strip and the chrome keys, through `CashierActionForm` or the held `CashierDialogFrame`; the law fails if any of them renders the spade console again or drops its header help.
