-- One statement function serves three triggers of one table and one of another,
-- each with its own transition tables; one row function serves both tables.
CREATE TABLE public.ca_fixture_rake (id integer PRIMARY KEY, day date, amount numeric);
CREATE TABLE public.ca_fixture_wallet (id integer PRIMARY KEY, day date, delta numeric);
CREATE TABLE public.ca_fixture_days (day date, total numeric);
CREATE FUNCTION public.ca_fixture_changed_rows() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NULL; END $f$;
CREATE FUNCTION public.ca_fixture_row_written() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NULL; END $f$;
CREATE TRIGGER rake_added AFTER INSERT ON public.ca_fixture_rake REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.ca_fixture_changed_rows();
CREATE TRIGGER rake_changed AFTER UPDATE ON public.ca_fixture_rake REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.ca_fixture_changed_rows();
CREATE TRIGGER rake_removed AFTER DELETE ON public.ca_fixture_rake REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.ca_fixture_changed_rows();
CREATE TRIGGER rake_written AFTER INSERT ON public.ca_fixture_rake
  FOR EACH ROW EXECUTE FUNCTION public.ca_fixture_row_written();
CREATE TRIGGER wallet_written AFTER INSERT ON public.ca_fixture_wallet
  FOR EACH ROW EXECUTE FUNCTION public.ca_fixture_row_written();
