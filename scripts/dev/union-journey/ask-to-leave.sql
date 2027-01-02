-- Wednesday: he asks to leave. In a week with rake in it neither the union nor force lets him out.
\set ON_ERROR_STOP 1
set client_min_messages=warning;
select j.as_user(j.u(2)) \g /dev/null
select j.engine() \g /dev/null
insert into union_leave_requests(union_id,club_id,club_name,requester_user_id) values (j.u(900),j.u(902),'Crossing',j.u(2)) returning id as r \gset
select fn_union_decide_leave(:'r',true,j.u(1))->>'message';
select fn_union_release_club(j.u(900),j.u(902),j.u(1),'x',true)->>'message';
select status from union_leave_requests; select union_id from clubs where id=j.u(902);
