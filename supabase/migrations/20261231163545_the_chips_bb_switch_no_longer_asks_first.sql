-- THE CHIPS / BB SWITCH NO LONGER ASKS "ARE YOU SURE?" UNLESS THE PLAYER WANTS IT TO.
--
-- Dan 2026-12-31 approved turning the question off by default. A click on a chip
-- amount changes only how numbers are printed on that player's own screen, moves
-- no chip, and one more click undoes it; the question could open on a running
-- clock. 20261225162931 created confirm_bb_switch NOT NULL DEFAULT true, so every
-- row reads true because the column was born that way, not because anybody asked
-- for it. The default becomes false and the inherited true goes with it. Anyone
-- who wants the question turns it on in Table Settings, and it stays on.
--
-- Safe in either order with the app: an older app that reads false does not ask,
-- and a newer one that still reads true asks as it did yesterday. Display only:
-- no chip, seat or game row is read or written.
--
-- LOCKS: user_table_settings alone, about 1,300 rows, one catalog-only default
-- change and one short update.
--
-- @live-proof: (SELECT column_default = 'false' FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_table_settings' AND column_name = 'confirm_bb_switch')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.user_table_settings
  ALTER COLUMN confirm_bb_switch SET DEFAULT false;

UPDATE public.user_table_settings
   SET confirm_bb_switch = false
 WHERE confirm_bb_switch;

COMMENT ON COLUMN public.user_table_settings.confirm_bb_switch IS
  'Ask before a click on a chip amount switches chips and big blinds. Off unless the player turns it on (Dan 2026-12-31).';

COMMIT;
