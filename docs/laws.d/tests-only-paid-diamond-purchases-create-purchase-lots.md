# Law: Only Paid Diamond Store Purchases Create `diamond_purchase_lots` Rows

- **Test:** `tests/only-paid-diamond-purchases-create-purchase-lots.law.test.ts`
- **Rule:** Only verified paid Diamond Store purchase clearing paths may insert rows into `public.diamond_purchase_lots`. Free rewards, missions, streaks, 3-card Diamond Wheel wins, and player-to-player diamond gifts must never create purchase lots, and the refund/chargeback alert trigger remains installed on `public.diamond_purchase_lots`.
