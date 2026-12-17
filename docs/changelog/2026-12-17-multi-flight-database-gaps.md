# Multi-Flight: Decided Flights, Per-Flight Limits, Add-Ons And Tickets

**What this adds** (`20261217180325`, switched off behind the multi-flight capability):
- a flight down to one player bags early once its late registration and rebuy window
  are closed (before, `fn_begin_flight_end` refused anything but the end level, so a
  decided flight could never end); the merge opens at the common end level + 1;
- re-entry and rebuy limits count the current flight (`fn_flight_purchase_count`); the
  chip purchase body (`8cff5d39...`) changed only in its two limit comparisons and every
  other event passes the same event-wide count through;
- the flight seal refuses add-on events (an add-on deadline finalizes the pool at the
  first flight);
- the ticket door (`935b9d81...`) answers `tickets_not_offered_for_flights` for a flight
  event: it records no funding receipt, so a ticket entry would have no membership.

**Not built.** Thin-flight cancel and refund: the per-entry refund lives inside
`atomic_cancel_tournament`, which refuses started events, and the exact settler admits
only its listed sources. A thin flight is refused its start; its entries stay unharmed.

**Hardening.** `tests/a-flight-limits-count-per-flight-and-closed-doors-stay-closed.law.test.ts`;
the harness (51 cases, PostgreSQL 16 and 17) proves the five bodies equal their pinned
images plus their replacements and the early bag end to end.
