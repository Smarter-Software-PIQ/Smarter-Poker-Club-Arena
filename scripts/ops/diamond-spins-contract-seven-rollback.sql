-- THE WAY BACK FROM DIAMOND SPINS CONTRACT 7 (written with the migration that
-- turned it on, 2026-12-23). Only for a wrong payment or players who are stuck.
--
-- One statement. New spins are dealt contract 6 again from its commit. Nothing
-- won is lost: a contract 7 prize still waiting plays and pays by its own sealed
-- record, a lost answer is still replayed, an unplayed game still pays 1.5x after
-- a day, and the prize pool keeps its count. It changes nothing when the release
-- is not on 7. Proved by tests/sql/diamond-spins-contract-seven.sql, step 13.
UPDATE public.diamond_wheel_release SET contract_version=6 WHERE singleton AND contract_version=7;
