# The Cashier's last gaps (2026-12-22)

Three things the day's hardening had only made honest are now finished.

**A lost mint settles itself.** The Chip Mint keeps its retry key on the device,
so a mint made on one device was invisible on another, and "Got No Answer" stayed
up for ever if that mint never landed. The mint already writes a receipt its
maker can read (`chip_transactions`, `metadata.op_id`). The sheet now asks for
it: found means it went through and says so; missing more than two minutes after
the last attempt (the API stops a request at eight seconds) means it never
landed; an unreadable ledger settles nothing. It also shows "Your Last Mint" at
this treasury, whichever device made it.

**A searched history has its own totals.** The totals read takes no search, so
they were hidden during one. `fn_cashier_history_search_summary` answers the same
fields over exactly the entries the search finds. Compared with the live search
in a rolled-back probe across four members and five filters: entries and chips
matched in every case the search could return whole.

**Grant Promo is offered to who may grant.** Every club admin saw the form;
`fn_promo_disburse` accepts only the union's owner, or a standalone club's owner
or co-owner. The page now reads the same rule and says who can. The server still
decides, and a failed read is not shown as a refusal.

Left off on purpose: the Reduce Credit Line control. Agents are prepaid and carry
no credit line (owner ruling, 2026-10-15).

Pinned by `tests/components/chip-mint-key-outlives-the-sheet.test.tsx`,
`tests/unit/promoGrantRight.test.ts`, `tests/unit/cashier-trade-launch-audit.test.tsx`
and `tests/a-cashier-type-list-stays-inside-its-index.law.test.ts`.
