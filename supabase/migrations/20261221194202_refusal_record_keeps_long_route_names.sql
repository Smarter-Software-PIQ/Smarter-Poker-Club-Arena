-- The refusal record keeps long route names.
--
-- WHY (2026-12-21): both recording functions replaced every run of 20 or more
-- letters, digits, "_" or "-" with ":id", to keep tokens out of the table. Real
-- route names are that long: /api/club-arena/my-pending-chip-offer was stored
-- as /api/club-arena/:id, so 119 refusals on 2026-12-21 could not be traced to
-- a route. A long run is now treated as an id only when it holds a digit
-- (tokens, hashes and ids do; route names do not). UUIDs and bare numbers are
-- removed as before. The API applies the same rule before it sends.
--
-- Both functions are REPLACED, so each is pinned to the body installed today:
-- the migration aborts if either was changed by anyone since.
--
-- ROLLBACK: re-run the function bodies from 20261220224302 and 20261221121025.

do $$ begin
  if md5(pg_get_functiondef('public.fn_record_rate_limit_refusals(jsonb)'::regprocedure)) <> '3646193a9a356500dae9995f72456b1a' then
    raise exception 'fn_record_rate_limit_refusals(jsonb) is not the body installed by 20261220224302; read the installed body before replacing it';
  end if;
  if md5(pg_get_functiondef('public.fn_record_rate_limit_refusal_sources(jsonb)'::regprocedure)) <> '16b8886e1b9118df8664541c01aaa6a2' then
    raise exception 'fn_record_rate_limit_refusal_sources(jsonb) is not the body installed by 20261221121025; read the installed body before replacing it';
  end if;
end $$;

create or replace function public.fn_record_rate_limit_refusals(p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_row jsonb;
  v_route text;
  v_cap text;
  v_n bigint;
  v_written integer := 0;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'rate_limit_refusals_rows_invalid' using errcode = '22023';
  end if;
  for v_row in select value from jsonb_array_elements(p_rows) limit 60 loop
    if jsonb_typeof(v_row) <> 'object' then continue; end if;
    -- Ids never reach the table: UUIDs, long hex or token-like runs and bare
    -- numbers become ":id" here even if a caller forgot to remove them.
    v_route := coalesce(v_row ->> 'route', '');
    v_route := regexp_replace(v_route, '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', ':id', 'g');
    v_route := regexp_replace(v_route, '(?=[A-Za-z_-]*[0-9])[A-Za-z0-9_-]{20,}', ':id', 'g');
    v_route := regexp_replace(v_route, '(^|[/:])[0-9]+(?=$|[/:])', '\1:id', 'g');
    v_route := left(btrim(regexp_replace(v_route, '[^A-Za-z0-9/:._\[\]-]', '', 'g')), 120);
    v_cap := left(btrim(regexp_replace(coalesce(v_row ->> 'cap', ''), '[^A-Za-z0-9/:._-]', '', 'g')), 40);
    if v_route = '' or v_cap = '' then continue; end if;
    begin
      v_n := (v_row ->> 'n')::bigint;
    exception when others then
      continue;
    end;
    if v_n is null or v_n < 1 then continue; end if;
    v_n := least(v_n, 100000);
    insert into public.api_rate_limit_refusals as r (day, route, cap, refusals, last_refused_at)
    values (v_day, v_route, v_cap, v_n, now())
    on conflict (day, route, cap) do update
      set refusals = r.refusals + excluded.refusals, last_refused_at = excluded.last_refused_at;
    v_written := v_written + 1;
  end loop;
  delete from public.api_rate_limit_refusals where day < v_day - 90;
  return v_written;
end;
$$;

create or replace function public.fn_record_rate_limit_refusal_sources(p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_day date := (now() at time zone 'utc')::date;
  v_row jsonb;
  v_route text;
  v_page text;
  v_cap text;
  v_caller text;
  v_n bigint;
  v_written integer := 0;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'rate_limit_refusal_sources_rows_invalid' using errcode = '22023';
  end if;
  for v_row in select value from jsonb_array_elements(p_rows) limit 60 loop
    if jsonb_typeof(v_row) <> 'object' then continue; end if;
    -- Ids never reach the table: UUIDs, long hex or token-like runs and bare
    -- numbers become ":id" here even if a caller forgot to remove them.
    v_route := coalesce(v_row ->> 'route', '');
    v_route := regexp_replace(v_route, '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', ':id', 'g');
    v_route := regexp_replace(v_route, '(?=[A-Za-z_-]*[0-9])[A-Za-z0-9_-]{20,}', ':id', 'g');
    v_route := regexp_replace(v_route, '(^|[/:])[0-9]+(?=$|[/:])', '\1:id', 'g');
    v_route := left(btrim(regexp_replace(v_route, '[^A-Za-z0-9/:._\[\]-]', '', 'g')), 120);
    v_page := coalesce(v_row ->> 'page', '');
    v_page := regexp_replace(v_page, '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', ':id', 'g');
    v_page := regexp_replace(v_page, '(?=[A-Za-z_-]*[0-9])[A-Za-z0-9_-]{20,}', ':id', 'g');
    v_page := regexp_replace(v_page, '(^|[/:])[0-9]+(?=$|[/:])', '\1:id', 'g');
    v_page := left(btrim(regexp_replace(v_page, '[^A-Za-z0-9/:._\[\]-]', '', 'g')), 120);
    if v_page = '' then v_page := 'unknown'; end if;
    v_cap := left(btrim(regexp_replace(coalesce(v_row ->> 'cap', ''), '[^A-Za-z0-9/:._-]', '', 'g')), 40);
    v_caller := case when v_row ->> 'caller' = 'in' then 'in' else 'out' end;
    if v_route = '' or v_cap = '' then continue; end if;
    begin
      v_n := (v_row ->> 'n')::bigint;
    exception when others then
      continue;
    end;
    if v_n is null or v_n < 1 then continue; end if;
    v_n := least(v_n, 100000);
    insert into public.api_rate_limit_refusal_sources as r (day, route, cap, page, caller, refusals, last_refused_at)
    values (v_day, v_route, v_cap, v_page, v_caller, v_n, now())
    on conflict (day, route, cap, page, caller) do update
      set refusals = r.refusals + excluded.refusals, last_refused_at = excluded.last_refused_at;
    v_written := v_written + 1;
  end loop;
  delete from public.api_rate_limit_refusal_sources where day < v_day - 90;
  return v_written;
end;
$$;

revoke all on function public.fn_record_rate_limit_refusals(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.fn_record_rate_limit_refusals(jsonb) to service_role;
revoke all on function public.fn_record_rate_limit_refusal_sources(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.fn_record_rate_limit_refusal_sources(jsonb) to service_role;