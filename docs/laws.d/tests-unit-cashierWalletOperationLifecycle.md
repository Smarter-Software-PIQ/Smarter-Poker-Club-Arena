# tests/unit/cashierWalletOperationLifecycle.law.test.ts

Every Cashier wallet operation reservation closes its journal entry on definitive refusal and releases its in-flight wire guard in a finally block.
