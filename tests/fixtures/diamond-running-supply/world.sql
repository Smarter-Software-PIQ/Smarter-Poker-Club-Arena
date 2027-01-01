-- The world the six writers are played in, after the lane seed: player d owns the
-- Diamond Spins club, player e leaves with a balance, three players owe cash rake.
INSERT INTO public.profiles (id, username, diamonds) VALUES ('00000000-0000-0000-0000-00000000000e', 'player_e', 0);
UPDATE public.profiles SET diamonds = 700 WHERE id = '00000000-0000-0000-0000-00000000000e';
INSERT INTO public.diamond_transactions(user_id, type, transaction_type, amount, balance_after, reference_id, description)
VALUES ('00000000-0000-0000-0000-00000000000e', 'purchase', 'purchase', 700, 700, 'seed-purchase:e', 'Fixture purchase');

-- Yesterday closed 1,000 up; today is open and holds 400.
INSERT INTO public.diamond_spin_movements(operation_id, owner_id, day, club_id, host_id, host_kind, player_id, kind, amount, description)
SELECT 'seed:' || off, '00000000-0000-0000-0000-00000000000d', (clock_timestamp() AT TIME ZONE 'America/Chicago')::date - off,
       '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c1', 'club',
       '00000000-0000-0000-0000-00000000000a', 'entry', amt, 'Fixture entries'
  FROM (VALUES (1, 1000), (0, 400)) v(off, amt);
INSERT INTO public.diamond_spin_days(owner_id, day, pending_diamonds, entry_diamonds, movement_count)
SELECT owner_id, day, amount, amount, 1 FROM public.diamond_spin_movements;

INSERT INTO public.ca_diamond_rake_accrual(table_id, hand_number, arena_id, user_id, kind, amount)
SELECT '00000000-0000-0000-0000-0000000000e1', g, '002c2d27-9584-4e52-835a-bb2be148fc81',
       (ARRAY['00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-00000000000b',
              '00000000-0000-0000-0000-00000000000c']::uuid[])[1 + g % 3], 'rake', g
  FROM generate_series(1, 9) g;

-- A long register: 20,000 movements that cancel, and the issue behind what the arena holds.
INSERT INTO public.ca_mint_ledger(op_id, action, asset, holder_type, holder_id, amount, balance_before, balance_after, supply_after, reason)
SELECT 'seed-history:' || g, CASE WHEN g % 2 = 0 THEN 'mint' ELSE 'burn' END, 'diamonds', 'circulation',
       '00000000-0000-0000-0000-0000000000cc', 5, 0, 0, 0, 'Fixture: an old movement'
  FROM generate_series(1, 20000) g;
INSERT INTO public.ca_mint_ledger(op_id, action, asset, holder_type, holder_id, amount, balance_before, balance_after, supply_after, reason)
SELECT 'seed-float', 'mint', 'diamonds', 'circulation', '00000000-0000-0000-0000-0000000000cc', public.fixture_identity(),
       0, 0, 0, 'Fixture: what the arena holds was issued';
-- Chips share the register and must never reach the Diamond supply.
INSERT INTO public.ca_mint_ledger(op_id, action, asset, holder_type, holder_id, amount, balance_before, balance_after, supply_after, reason)
VALUES ('seed-chips', 'mint', 'chips', 'club', '00000000-0000-0000-0000-0000000000c1', 999999, 0, 0, 0, 'Fixture: chips are not Diamonds');

CREATE TRIGGER trg_ca_journal_profile_deletion BEFORE DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_journal_profile_deletion();
DO $$ BEGIN
  IF public.fixture_identity() <> 0 THEN RAISE EXCEPTION 'the world is not whole (%)', public.fixture_identity(); END IF;
END $$;
