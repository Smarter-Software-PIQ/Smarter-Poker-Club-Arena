# tests/club-counter-lock-order-and-zero-rake-bbj-drop.law.test.ts

Tournament add-on batches defer `public.ca_club_data_game_ct` upserts through `fn_ca_addon_pass_collect` and flush once at batch end in deterministic club order (preventing cross-club `DatabaseDeadlocksElevated`), and `public.fn_rake_bbj_invariants` accepts zero-rake hands with a BBJ drop only when `bbj_contributions` holds the exact drop in the game's owning pool with balanced portions.
