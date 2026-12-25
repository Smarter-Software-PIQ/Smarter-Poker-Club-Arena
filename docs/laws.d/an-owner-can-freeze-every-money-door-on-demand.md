# tests/an-owner-can-freeze-every-money-door-on-demand.law.test.ts

An owner (profiles.role god) or a trusted database session can open an emergency money freeze that makes fn_platform_frozen() true until cleared; nobody else can, anon cannot execute it, production's freeze clauses stay intact, and every later redefinition of fn_platform_frozen keeps the emergency clause (native proof: tests/sql/emergency-money-freeze-2026-12-11/run.sh).
