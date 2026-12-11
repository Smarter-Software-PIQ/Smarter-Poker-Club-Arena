-- Every fixture door, called once. Used before and after the install.
SELECT public.fn_cashier_player_wallet_send(gen_random_uuid(), gen_random_uuid(), 1, 'player_wallet', 'x', gen_random_uuid());
SELECT public.fn_crash_cashout(gen_random_uuid(), 2);
SELECT public.fn_union_deposit_from_wallet(gen_random_uuid(), 1, 'x', gen_random_uuid());
SELECT * FROM public.atomic_chip_transfer(gen_random_uuid(), gen_random_uuid(), 1, 'k', 'n', gen_random_uuid(), gen_random_uuid());
SELECT public.fn_reassign_club_members(gen_random_uuid(), ARRAY[gen_random_uuid()], gen_random_uuid(), gen_random_uuid(), gen_random_uuid());
