-- The staff card and the Terms door, with quiet stand-ins for owners they only read.
create or replace function auth.role() returns text language sql as $$select coalesce(nullif(current_setting('lab.role',true),''),'service_role')$$;
create or replace function auth.uid() returns uuid language sql as $$select nullif(current_setting('lab.me',true),'')::uuid$$;
create or replace function fn_ca_is_club_staff(uuid,uuid) returns boolean language sql as $$select $2=lu('boss')$$;
create or replace function fn_club_bank_role(uuid,uuid) returns text language sql as 'select null::text';
create or replace function fn_club_cashier_can_transact(uuid,uuid,uuid) returns boolean language sql as 'select false';
create or replace function fn_club_effective_min_cashout(uuid) returns numeric language sql as 'select 50::numeric';
create or replace function fn_club_effective_cashout_cooldown_hours(uuid) returns integer language sql as 'select 0';
create or replace function fn_ca_promo_cluster_matches(uuid) returns jsonb language sql as $$select '{"matched":false,"signals":[]}'::jsonb$$;
create table if not exists rakeback_periods(club_id uuid,user_id uuid,rakeback_amount numeric,status text);
create table if not exists ca_club_rake_daily_user(club_id uuid,user_id uuid,rake_cents bigint);
alter table profiles add column if not exists club_arena_tos_accepted_at timestamptz, add column if not exists club_arena_tos_revision text;
create or replace function fn_ca_bridge_rate() returns integer language sql as 'select 100';
