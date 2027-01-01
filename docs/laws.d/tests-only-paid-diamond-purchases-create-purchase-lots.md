# tests/only-paid-diamond-purchases-create-purchase-lots.law.test.ts

Only verified paid Diamond Store purchase clearing paths may insert rows into `public.diamond_purchase_lots`, and the refund/chargeback alert trigger remains installed on `public.diamond_purchase_lots`.

VIP Diamonds are restricted (owner, 2026-12-31): the $1 first month, a VIP renewal and the lifetime month have no purchase lot, so a spin paid with them pays promo chips. Every Diamond in a purchased pack counts as purchased, its bonus included.
