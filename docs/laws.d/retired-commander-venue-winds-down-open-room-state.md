# tests/retired-commander-venue-winds-down-open-room-state.law.test.ts

Retiring, deactivating, or suppressing a `public.poker_venues` row disables `commander_enabled` when `retired_at` is set and atomically winds down any open Commander tournaments, games, table sessions, dealer rotations, seats, tables, and `commander_venue_settings.room_open` state via `smarter_private.wind_down_retired_commander_venue` so a retired test or closed room never remains open or triggers active room-health alarms.
