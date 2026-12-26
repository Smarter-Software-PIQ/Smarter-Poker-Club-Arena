# A cashier row is picked where it stands

**Seen.** Scoped Cashier UI Proof 51836076910 (1:24 PM Chicago, December 25) ticked one member and the page showed two selected. Claim Back then asked who it was for.

**Why.** The Cashier paints the roster page by page and reads each member's last transaction afterwards. Every arrival re-orders the rows, and they could be tapped the whole time. A tap that met a re-order picked a member the operator was not looking at.

**Fix.** A row cannot be picked until its last page and its sort keys have arrived, so its place is final. The same holds while the roster is read again after a send. If the sort keys cannot be read, the rows keep the order they have and can be picked. Reading, searching and opening a member are unchanged.

**Stays fixed.** `tests/unit/cashier-trade-launch-audit.test.tsx`, "a member is picked where they stand", fails on the old page. The browser proof waits for the checkbox to open, as a person does.
