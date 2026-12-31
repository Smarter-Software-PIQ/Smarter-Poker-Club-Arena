# tests/only-paid-diamond-purchases-create-purchase-lots.law.test.ts

Only verified paid Diamond Store purchase clearing paths may insert rows into `public.diamond_purchase_lots`, and the refund/chargeback alert trigger remains installed on `public.diamond_purchase_lots`.
