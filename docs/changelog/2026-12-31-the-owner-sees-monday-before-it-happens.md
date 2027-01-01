# The owner sees Monday before it happens, and a missed check speaks (2026-12-31)

Three faults in the weekly money notices, and why each was there.

1. **The Sunday night look was silent when things were fine.** `fn_weekly_accounting_preflight_tick`
   wrote only on a fault, so a clean week and a dead job looked the same, and the first time anyone
   saw the week's numbers was on the invoices. It now sends one Monday Preview every Sunday night:
   what each side is likely to owe, how many clubs or agents look unusual, and the old faults when
   there are any. Invoices never wait for it.
2. **An overdue notice opened nothing.** The insert never wrote `action_url` (23 notices in ten
   days). It now opens the invoice's own conversation and obeys the issuer's reminder switch.
3. **No check could report that it was not running.** Every weekly check reports what it finds; if
   the job itself stopped there was nobody to say so. `fn_weekly_close_check_ran` is asked by World
   Hub's `push-dispatch` (Open Claw, a different scheduler from pg_cron), and raises one critical
   alert and one Messenger post when a union has gone two hours unchecked from 11 AM Monday.

What holds it: `scripts/ci/test-union-promo-carryover-and-accounting-ops.py` (18 checks on a real
PostgreSQL), which pins the message, the links, the switch, once-only and the clearing.
