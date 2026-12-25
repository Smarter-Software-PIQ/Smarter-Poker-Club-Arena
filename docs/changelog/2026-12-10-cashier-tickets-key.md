# Cashier tickets: where they are, how many, and who took one back (2026-12-10)

Dan, 2026-12-10: "make it more clear in the cashier page where to find the
tickets, and how many you have", then the follow-up list he ordered built:
"FULLY BUILD, FIX AND ENHANCE ALL OF THESE".

## What was wrong

- A ticket sent to a player sat behind the collapsed "Requests, Tickets And
  Tools" drawer, whose one number added chip requests and tickets together.
  TheRake held a 35.00 Cashier Ticket for six hours without knowing.
- A ticket arrived in silence and was taken back in silence: no notice either
  way, and no reason kept.
- An issuer could not see what he had out, management could not see the
  club's outstanding tickets with their value, and nothing capped how much an
  agent could send in tickets in a day.
- Ticket rows inherited the roster's grid (checkbox, portrait, wallet), which
  squeezed a ticket into "From Member / 35 REDEEM".

## What changed

Client (`src/pages/CashierTradePage.tsx`, `.module.css`):

- A **Tickets** key on the Wallet Actions row for every role: "N Ready" or
  "None Waiting", the lit primary while any ticket waits, one tap to the
  Ticket Vault. `?tab=tickets` opens the Cashier straight on the vault (the
  link every ticket notice carries).
- The drawer counts chip requests only, so nothing is counted twice.
- The Ticket Vault shows chrome readouts (Ready To Use, Sent Out Unused, Club
  Outstanding for owners and admins, Sent Today against a limit), then the
  tickets in three groups: Ready To Use, Sent By You (with a name search past
  five), Past Tickets (with the reason a ticket was taken back).
- Cancel opens a take-back form: the holder is told why, 3 to 200 characters.
- The owner sets or clears the club's daily ticket limit in the vault.
- Counts re-read when the player returns to the tab; no subscription.
- Ticket rows lay out as name, value, action on the ledger-row rim.

Footer (`src/components/club/ClubBottomNav.tsx`, `useHeldTicketCount`): the
Cashier door carries a lit count of waiting tickets on every page, announced
to screen readers.

Database:

- `20261211012558` (installs at merge): `fn_cashier_ticket_book`,
  `fn_cashier_cancel_ticket_with_reason` (escrow still moves through the
  unchanged `fn_cancel_tournament_ticket`), `fn_cashier_set_ticket_send_limit`,
  side tables `ca_ticket_cancel_reasons` and `ca_club_ticket_send_limits`, and
  the two trigger functions.
- `20261211012603` (04:00 daily window, it locks `tournament_tickets`): the
  BEFORE INSERT daily-limit guard (SQLSTATE `CATL1`, owners and platform
  awards never limited) and the AFTER INSERT "Ticket Received" notice for
  every new ticket, whichever door issued it. A failed notice never blocks a
  ticket.

## Decided against, and why

- Binding Send Ticket to a tournament again: the Oct 29 value-ticket design
  (`2026-10-29-cashier-value-tickets.md`) replaced that on purpose, and
  registration already offers a matching ticket in the Sign Up card.
- A ticket expiry date: enforcing it means changing the pinned tournament
  admission finders, or a scheduled job that moves money (CLAUDE.md 10.12).
  A take-back with a reason covers the need.

## Proof

- `tests/unit/cashierTicketBook.pg.test.ts`: both migrations on a real
  PostgreSQL, installed twice, 30 cases (notices, limit, owners and platform
  awards exempt, failed notice, reasons, replay, book per viewer, grants).
- `tests/unit/cashierTicketBookClient.test.tsx`, new cases in
  `cashierCanonicalEntrance.test.tsx`, updated pins in the launch audit,
  promo law, redeemable and entry-ticket tests.
- `tests/e2e/production-cashier.spec.ts` checks the live Tickets key opens
  the vault after deploy.
- Audit of open tickets on 2026-12-10: one human wallet ticket (1.00, KINGS
  CLUB) and 140 entry-only satellite awards held by horses (27,350.00); 130 of
  those are reusable same-value tickets whose original target completed.
  Reported to the Horse lane, not changed here.
