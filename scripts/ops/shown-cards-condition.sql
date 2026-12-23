-- THE ONE CONDITION UNDER WHICH A PERSON'S CARDS MAY BE READ (muckaudit24, 2026-12-22).
-- True only when hand_history.showdown lists the player with "mucked": false written out. ca_hand_facts.went_to_showdown is
-- NOT this condition: it is true for everyone who had not folded when the hand ended, a mucked loser included, and that table
-- keeps his cards. Law: tests/a-persons-cards-are-read-only-when-shown.law.test.ts.
-- __HAND__ is the hand_history alias, __USER__ the player id expression. JavaScript: shown-cards.mjs. A static .sql file
-- carries the line below with both names filled in.
exists (select 1 from jsonb_array_elements(case when jsonb_typeof(__HAND__.showdown) = 'array' then __HAND__.showdown else '[]'::jsonb end) sd where sd->>'user_id' = __USER__::text and sd->>'mucked' = 'false')
