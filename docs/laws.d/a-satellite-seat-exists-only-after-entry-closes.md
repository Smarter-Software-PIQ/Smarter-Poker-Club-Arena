# tests/a-satellite-seat-exists-only-after-entry-closes.law.test.ts

Incident 8a3db051, 2026-12-10: `fn_ca_satellite_flag_hands_after_seats` dates
"the field reached its seats" from the later of the seats + 1 bust and the
frozen plan's `entry_closed_at`, because no seat exists while entry (late
registration, rebuys, the add-on) is open; a field that never had seats + 1
players reached its seats at the close, and an event with no frozen plan is
clean. It still raises one critical `satellite.hand_dealt_after_seats` alert
per tournament and never refuses the settlement.
