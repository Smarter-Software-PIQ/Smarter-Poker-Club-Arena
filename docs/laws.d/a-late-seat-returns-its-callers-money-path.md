# tests/a-late-seat-returns-its-callers-money-path.law.test.ts

fn_seat_late_registrant_before_maintenance_gate restores the caller's app.money_path immediately before every RETURN and in its EXCEPTION WHEN OTHERS handler, so a satellite settlement that seats one late qualifier can still pay the next through fn_settle_tournament_obligation (2026-10-20: Prime Time Satellite 10 refused by R3 with money_path=fn_seat_late_registrant).
