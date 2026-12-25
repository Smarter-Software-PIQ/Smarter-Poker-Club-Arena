-- CASH AND TOURNAMENTS EACH KEEP THEIR OWN CHIPS / BB CHOICE, AND THE SWITCH ASKS FIRST.
--
-- Dan 2026-12-25: "Separate choices for cash and tournaments, so a player can
-- keep BB in one and chip totals in the other ... Everyone's current choice
-- would carry over to both, so nobody's table changes on its own", and an "are
-- you sure?" before a click on a stack switches the display.
--
-- show_stack_in_bb was one choice for every table. It becomes the cash choice and
-- show_stack_in_bb_tournament is the tournament one. Every saved row is copied
-- across once, here, so a tournament table opens exactly as it did yesterday.
-- confirm_bb_switch is that question. It starts on; "Don't Ask Again" turns it off.
--
-- The app that reads these ships after this is installed. Display only: no chip,
-- seat or game row is read or written.
--
-- LOCKS: user_table_settings alone, about 1,300 rows, for two constant-default
-- columns and one short update.
--
-- @live-proof: (SELECT count(*) = 2 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'user_table_settings' AND column_name IN ('show_stack_in_bb_tournament', 'confirm_bb_switch') AND is_nullable = 'NO')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.user_table_settings
  ADD COLUMN show_stack_in_bb_tournament boolean NOT NULL DEFAULT false,
  ADD COLUMN confirm_bb_switch boolean NOT NULL DEFAULT true;

UPDATE public.user_table_settings
   SET show_stack_in_bb_tournament = true
 WHERE show_stack_in_bb;

COMMENT ON COLUMN public.user_table_settings.show_stack_in_bb IS
  'Cash tables print chip amounts as big blinds (Dan 2026-12-25; before that, every table).';
COMMENT ON COLUMN public.user_table_settings.show_stack_in_bb_tournament IS
  'Tournament tables, Spins and Sit And Gos print chip amounts as big blinds. Copied from show_stack_in_bb once on 2026-12-25, separate since.';
COMMENT ON COLUMN public.user_table_settings.confirm_bb_switch IS
  'Ask before a click on a chip amount switches chips and big blinds. Do Not Ask Again turns it off.';

COMMIT;
