-- Roles as on Supabase: postgres owns the functions and is not a superuser.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN CREATE ROLE postgres LOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
GRANT ALL ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT authenticated TO postgres;

SET ROLE postgres;
-- A table the browser may write, and a log only the owner may write.
CREATE TABLE public.follows (id serial PRIMARY KEY, who text NOT NULL);
GRANT INSERT, SELECT ON public.follows TO authenticated;
GRANT USAGE ON SEQUENCE public.follows_id_seq TO authenticated;
CREATE TABLE public.follow_awards (follow_id integer NOT NULL);
REVOKE ALL ON public.follow_awards FROM PUBLIC;

-- Two of the listed signatures, granted the way production grants them
-- (by name to authenticated and service_role, not to PUBLIC or anon).
CREATE FUNCTION public.trgfn_award_follow() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
BEGIN
  INSERT INTO public.follow_awards (follow_id) VALUES (NEW.id);
  RETURN NEW;
END $f$;
REVOKE EXECUTE ON FUNCTION public.trgfn_award_follow() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.trgfn_award_follow() TO authenticated, service_role;
CREATE TRIGGER trg_award_follow AFTER INSERT ON public.follows
  FOR EACH ROW EXECUTE FUNCTION public.trgfn_award_follow();

CREATE FUNCTION public.zz_closed_period_is_immutable() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $f$
BEGIN
  IF OLD.who = 'closed' THEN RAISE EXCEPTION 'CLOSED_PERIOD_IS_IMMUTABLE'; END IF;
  RETURN NEW;
END $f$;
REVOKE EXECUTE ON FUNCTION public.zz_closed_period_is_immutable() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.zz_closed_period_is_immutable() TO authenticated, service_role;
GRANT UPDATE ON public.follows TO authenticated;
CREATE TRIGGER trg_closed_period BEFORE UPDATE ON public.follows
  FOR EACH ROW EXECUTE FUNCTION public.zz_closed_period_is_immutable();

-- An unlisted definer (not a trigger) that must stay as it is.
CREATE FUNCTION public.fn_unlisted_reader() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public AS $f$ SELECT 1 $f$;
REVOKE EXECUTE ON FUNCTION public.fn_unlisted_reader() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_unlisted_reader() TO authenticated;
RESET ROLE;
