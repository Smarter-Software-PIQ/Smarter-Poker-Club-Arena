CREATE OR REPLACE FUNCTION public.fn_enforce_club_enters_union_empty()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  b jsonb;
BEGIN
  IF NEW.club_id = NEW.union_id THEN
    RETURN NEW;
  END IF;

  -- Match the mint's row lock before checking the balances the union receives.
  -- @lifecycle-exclusive-lock: nothing may reach the club's balances between this check and the join.
  PERFORM 1 FROM public.clubs WHERE id = NEW.club_id FOR UPDATE;

  -- ONE WEEK, ONE BOOK. The rakeback book holds one row per player per week and
  -- refuses a week whose rake was recorded under two books, and that refusal stops
  -- the union's whole close. A club that took rake on its own this week joins
  -- once the week has turned.
  IF smarter_private.club_rake_recorded(NEW.club_id, NULL, public.fn_union_week_start(now()), 'infinity') THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This club has taken rake of its own this week and cannot join a union until the week turns.',
      HINT    = 'The accounting week turns Monday at 12:00 AM Pacific. Join after that, before the club deals a raked game.';
  END IF;

  b := public.fn_club_union_join_blockers(NEW.club_id);

  IF (b->>'is_empty')::boolean THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = 'check_violation',
    MESSAGE = 'This club still holds chips and cannot join a union yet.',
    DETAIL  = format(
      'treasury %s, club promo %s, member wallets %s across %s members, horse bankrolls %s across %s horses, agent wallets %s across %s agents, %s on the felt in %s open seats, BBJ pool %s. Total %s.',
      b->>'club_treasury', b->>'club_promo',
      b->>'member_wallets', b->>'member_count',
      b->>'horse_wallets', b->>'horse_count',
      b->>'agent_wallets', b->>'agent_count',
      b->>'chips_on_felt', b->>'open_seats',
      b->>'bbj_pool', b->>'total'),
    HINT    = 'Cash your players and agents down to zero, close the tables and empty the treasury first. Once the club is in the union, the union funds it.';
END;
$function$;
