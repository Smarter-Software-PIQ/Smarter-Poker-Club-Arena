-- Monday, after the union paid the week: he leaves, with an agent still owing on his credit line.
\set ON_ERROR_STOP 1
set client_min_messages=warning;
select now(); select j.engine() \g /dev/null
select id as r from union_leave_requests where status='pending' \gset
update agents set credit_used=75 where club_id=j.u(902);
select j.chips(),j.minted();
select fn_union_decide_leave(:'r',true,j.u(1));
select j.chips(),j.minted();
select union_id,club_commission_rate,spins_enabled from clubs where id=j.u(902);
select status from union_leave_requests; select count(*) from union_clubs; select club_id,earliest_period_start,reason from club_settlement_floor;
select user_id,title,message,link from notifications where data->>'kind'='union_membership' order by created_at,user_id;
