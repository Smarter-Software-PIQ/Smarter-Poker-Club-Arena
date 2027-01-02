-- The owner claims everything back, asks, and is refused while the bank is full. He empties it and is let in.
\set ON_ERROR_STOP 1
set client_min_messages=warning;
select j.as_user(j.u(2)) \g /dev/null
select count(fn_club_wallet_claim_back(j.u(902),user_id,chip_balance,'player_wallet','club_bank',NULL,gen_random_uuid())) from club_members where club_id=j.u(902) and chip_balance<>0;
select count(fn_club_bank_claim_back(j.u(902),user_id,agent_wallet_balance,'agent_wallet',NULL,gen_random_uuid())) from agents where club_id=j.u(902) and agent_wallet_balance>0;
select j.engine() \g /dev/null
insert into union_applications(union_id,club_id,applicant_user_id,club_name) values (j.u(900),j.u(902),j.u(2),'Crossing') returning id as a \gset
select fn_union_admit_club(j.u(900),j.u(902),0.9,j.u(1),:'a')->>'message';
select count(*) as live_tables from tables where not is_deleted; select union_id from clubs where id=j.u(902);
select j.as_user(j.u(2)) \g /dev/null
select fn_club_empties_its_bank(j.u(902),'Crossing',(fn_club_bank_emptying_state(j.u(902))->>'total')::numeric,gen_random_uuid())->>'success';
select j.engine() \g /dev/null
select j.chips(), j.minted();
select fn_union_admit_club(j.u(900),j.u(902),0.9,j.u(1),:'a');
select j.chips(), j.minted();
select status from union_applications;
