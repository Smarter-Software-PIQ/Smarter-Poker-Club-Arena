# Promo-Only Cashouts Are Approved From The 15th

**What was wrong.** The 15th was printed on the screens and in the Terms, but no approval read it. An owner could approve a Promo-Only cashout on any day. None had been requested since the rules went live, so none was paid early.

**Root cause.** The payout day was stored as a setting and returned as a label. The approval guard checked who approved, never when, and the test of that release looked for the words, not for a refusal.

**Fix.** The date is stamped on the request and enforced by the trigger every approval passes. Overdue alerts, agent warnings, auto-escalation and both stale refunds count from that date; without that, a request held for the 15th would have been reported overdue after 4 hours.

**Also.** Players hear 7 days and 48 hours before idle promo winnings go back, and once when they can cash out. Owners and co-owners hear on the 14th and the 15th what is due. The big-winner alert repeats only when the run doubles. The promo job's sweeps no longer hide a failure, and a stopped job raises an incident. The deposit check, 263 ms a wallet in production, has its own index.
