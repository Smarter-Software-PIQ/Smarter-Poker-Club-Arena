"""What the current Horse funding body reads beside the money it moves.

20270101202711 writes that body out whole for the first time since
20261129045324, so these journals now meet everything production's own body
asks for: a Horse on loan to a club outside a union, an add-on still in flight, a
Lightning top up, and a Lightning hand holding the chair. Every answer here is
"none": the journals prove the money of a plain cash reload.
"""


def horse_funding_neighbours(root):
 shipped=next((root/"supabase/migrations").glob("20270101202711_*.sql")).read_text()
 tables=[]
 for name in ("club_horse_visits",):
  start=shipped.index(f"CREATE TABLE smarter_private.{name} (")
  tables.append(shipped[start:shipped.index("\n);",start)+3].replace("CREATE TABLE","CREATE TABLE IF NOT EXISTS",1))
 return "CREATE SCHEMA IF NOT EXISTS smarter_private;\n"+"\n".join(tables)+"""
CREATE TABLE IF NOT EXISTS public.table_pending_addons(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),table_id uuid,user_id uuid,amount numeric,kind text,resolved_at timestamptz);
CREATE TABLE IF NOT EXISTS smarter_private.lightning_top_up_intents(table_id uuid,user_id uuid,status text);
CREATE OR REPLACE FUNCTION smarter_private.lightning_addon_blocked_by_other_live_hand(uuid,uuid)
 RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE OR REPLACE FUNCTION smarter_private.club_horse_may_borrow(uuid,numeric)
 RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'nobody here is on loan'; END $$;
CREATE OR REPLACE FUNCTION smarter_private.club_horse_borrowed(uuid,uuid,numeric)
 RETURNS void LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'nobody here is on loan'; END $$;
"""
