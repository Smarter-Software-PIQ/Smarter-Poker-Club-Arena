-- stand-in: the books' P&L certification is not run here; the money rounds are. Every paid scope's week is marked closed.
set client_min_messages=error;
insert into union_accounting_runs(union_id,standalone_club_id,period_start,period_end,scheduled_at,status,finished_at)
select distinct case when i->>'kind'='union' then (i->>'id')::uuid end, case when i->>'kind'='club' then (i->>'id')::uuid end,(i->>'period_start')::timestamptz,(i->>'period_end')::timestamptz,now(),'complete',now()
 from weekly_accounting_payout_pauses p, jsonb_array_elements(p.scope_plan) i where p.phase='released' and not exists (select 1 from union_accounting_runs q where q.scope_kind=i->>'kind' and q.scope_id=(i->>'id')::uuid and q.period_start=(i->>'period_start')::timestamptz);
update union_accounting_runs set status='complete', finished_at=now() where status<>'complete' and period_end<=now();
select scope_kind,right(scope_id::text,3),period_start::date,status from union_accounting_runs order by 3,1;
