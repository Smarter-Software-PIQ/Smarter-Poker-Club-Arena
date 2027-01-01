# The live cashier check expects the wallet that holds chips

**Seen.** After client release `d29f1b1f` the live cashier check failed (alert 466841). From 02:16Z on January 1 every client publication was held.

**The cashier was working.** Since #15552, Send Out opens on the wallet that holds chips (owner order, December 31). The test account has an empty Agent Wallet and can use the funded Main Bank. The check still expected the Agent Wallet.

**Why it took a second look to see.** The first run stopped after it had set the roster filter to Player, and that filter is saved on the account. The two second looks in the same job use the same account, so they failed earlier, on "No Members Match That Search.", which hid the first failure.

**A first repair was not enough.** #15590 accepts any wallet named "From Your ... Wallet". The Main Bank is named "From The Main Bank", which is where the test account's form opens.

**Fix.**

- The check reads the wallets and figures the form prints, and works out the wallet it should have opened on with the form's own rule.
- It sets the saved filter back to All Roles before it searches.

**Stays fixed.** The live cashier check is now mapped in `tests/e2e/production-spec-guards.json`. A change to the Send Out wallet rule runs the tests that share the check's rule before it merges. `tests/unit/cashierFundingVerdict.test.ts` covers the rule and refuses a wallet named by hand.

**Publishing.** `ops/live-check-fixes.json` names this fix, so its own publication goes through. If the check still fails on that release, the hold returns.
