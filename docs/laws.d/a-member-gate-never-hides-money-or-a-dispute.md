# tests/a-member-gate-never-hides-money-or-a-dispute.law.test.ts

The member gates of 2026-12-23 (25 free notes, the action log of hands older than 7 days, advanced stats) are decided on the server by `fn_vip_entitlement`, close only on an explicit false, and never withhold a result, a seat's money, a flagged hand or an existing note.
