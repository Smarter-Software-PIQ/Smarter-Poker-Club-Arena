-- Production's smarter_private.hg_event_alert on 2027-01-01, with the one line that held
-- two branches written one statement a line. It serves four tables.
CREATE SCHEMA IF NOT EXISTS smarter_private;
CREATE TABLE public.commander_home_games (id uuid, group_id uuid, host_id uuid, scheduled_date date, start_time time, timezone text, status text);
CREATE TABLE public.commander_home_game_tables (id uuid, game_id uuid, max_seats integer, status text);
CREATE TABLE public.commander_home_seat_reservations (id uuid, table_id uuid, seat_number integer, user_id uuid, status text, seat_event_id uuid, late_until timestamptz);
CREATE TABLE public.hg_seat_queue (id uuid, game_id uuid, user_id uuid, state text, offer_id uuid, offered_until timestamptz);
CREATE TABLE public.hg_exchange (id uuid, game_id uuid, state text);
CREATE FUNCTION smarter_private.hg_deliver_alert(g uuid, event_id uuid, kind text, audience text, title_ text, body_ text, operation_ text,
  target_user uuid DEFAULT NULL, target_table uuid DEFAULT NULL, sender_ uuid DEFAULT NULL, push_ boolean DEFAULT true, expiry_ timestamptz DEFAULT NULL)
  RETURNS jsonb LANGUAGE plpgsql AS $f$ BEGIN RETURN '{}'::jsonb; END $f$;
CREATE OR REPLACE FUNCTION smarter_private.hg_event_alert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE game_ public.commander_home_games%ROWTYPE; e uuid; g uuid;
BEGIN
 IF TG_TABLE_NAME='commander_home_games' THEN
   e:=NEW.id; g:=NEW.group_id;
   IF OLD.status='draft' AND NEW.status IN ('scheduled','confirmed') THEN
    PERFORM smarter_private.hg_deliver_alert(g,e,'new','members','New Game Scheduled',
      'Open To RSVP Or Pick A Seat.','new:'||e,NULL,NULL,NEW.host_id);
   ELSIF NEW.status='in_progress' AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM smarter_private.hg_deliver_alert(g,e,'started','attending','Game Started','Open The Lineup.','start:'||e);
   ELSIF NEW.status='completed' AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM smarter_private.hg_deliver_alert(g,e,'ended','confirmed','Game Ended','Thanks For Playing.','end:'||e);
   ELSIF NEW.status IN ('scheduled','confirmed') AND
     (NEW.scheduled_date,NEW.start_time,NEW.timezone) IS DISTINCT FROM (OLD.scheduled_date,OLD.start_time,OLD.timezone)
   THEN
    PERFORM smarter_private.hg_deliver_alert(g,e,'changed','attending','Schedule Changed',
      'Check The Updated Date And Time Before You Travel.','change:'||gen_random_uuid());
   END IF;
   RETURN NEW;
 END IF;
 IF TG_TABLE_NAME='commander_home_seat_reservations' THEN
   e:=NEW.seat_event_id;
 ELSE
   e:=NEW.game_id;
 END IF;
 SELECT * INTO game_ FROM public.commander_home_games WHERE id=e AND status IN ('scheduled','confirmed','in_progress');
 IF NOT FOUND THEN RETURN NEW; END IF;
 g:=game_.group_id;
 IF TG_TABLE_NAME='commander_home_game_tables' THEN
   IF NEW.status='running' AND (TG_OP='INSERT' OR OLD.status<>'running') THEN
    PERFORM smarter_private.hg_deliver_alert(g,e,'started','attending','Game Started','Open The Lineup.','start:'||e);
   END IF;
   IF NEW.status IN ('open_for_rsvp','running') AND (TG_OP='INSERT' OR OLD.status NOT IN ('open_for_rsvp','running'))
      AND EXISTS(SELECT 1 FROM public.commander_home_game_tables WHERE game_id=e AND id<>NEW.id AND status IN ('open_for_rsvp','running')) THEN
    PERFORM smarter_private.hg_deliver_alert(g,e,'table','attending','Another Table Opened',
      'Check The Lineup For Seats.','table:'||NEW.id);
   END IF;
 ELSIF TG_TABLE_NAME='hg_seat_queue' THEN
    PERFORM smarter_private.hg_deliver_alert(g,e,'promoted','direct','A Seat Is Held For You',
      'Open The Lineup To Accept Your Waitlist Offer Before It Expires.','offer:'||NEW.offer_id,NEW.user_id,
      NULL,NULL,true,NEW.offered_until);
 ELSE
   IF NEW.status='reserved' AND NEW.user_id IS NOT NULL AND
     (TG_OP='INSERT' OR (OLD.status,OLD.seat_number,OLD.table_id) IS DISTINCT FROM (NEW.status,NEW.seat_number,NEW.table_id)) THEN
     PERFORM smarter_private.hg_deliver_alert(g,e,'reserved','direct','Seat Reserved',
       'Your Seat Is '||NEW.seat_number||'. Open The Lineup For Details.','reserved:'||gen_random_uuid(),NEW.user_id);
   ELSIF TG_OP='UPDATE' AND NEW.late_until IS NOT NULL AND OLD.late_until IS DISTINCT FROM NEW.late_until THEN
     PERFORM smarter_private.hg_deliver_alert(g,e,'late','direct','Player Running Late',
       'Check The Arrival Update For Seat '||NEW.seat_number||'.','late:'||gen_random_uuid(),game_.host_id);
   ELSIF TG_OP='UPDATE' AND OLD.status IN ('reserved','seated') AND NEW.status NOT IN ('reserved','seated')
    AND NOT EXISTS(SELECT 1 FROM public.hg_exchange WHERE game_id=e AND state='moving')
    AND NOT EXISTS(SELECT 1 FROM public.hg_seat_queue WHERE game_id=e AND state IN ('waiting','offered'))
    AND EXISTS(SELECT 1 FROM public.commander_home_game_tables t WHERE t.id=NEW.table_id AND t.status IN ('open_for_rsvp','running')
      AND (SELECT count(*) FROM public.commander_home_seat_reservations s
        WHERE s.table_id=t.id AND s.status IN ('reserved','seated'))=t.max_seats-1)
   THEN
     PERFORM smarter_private.hg_deliver_alert(g,e,'available','unseated','Seat Available',
       'A Numbered Seat Opened. Check Availability.','open:'||gen_random_uuid(),NULL,NULL,NEW.user_id);
   END IF;
 END IF;
 RETURN NEW;
END $function$
;
CREATE TRIGGER hg_game_alert AFTER UPDATE OF status, scheduled_date, start_time, timezone ON public.commander_home_games
  FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_event_alert();
CREATE TRIGGER hg_table_alert AFTER INSERT OR UPDATE OF status ON public.commander_home_game_tables
  FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_event_alert();
CREATE TRIGGER hg_reservation_alert AFTER INSERT OR UPDATE OF status, seat_number, table_id, late_until ON public.commander_home_seat_reservations
  FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_event_alert();
CREATE TRIGGER hg_offered_alert AFTER UPDATE OF state, offer_id ON public.hg_seat_queue
  FOR EACH ROW EXECUTE FUNCTION smarter_private.hg_event_alert();
