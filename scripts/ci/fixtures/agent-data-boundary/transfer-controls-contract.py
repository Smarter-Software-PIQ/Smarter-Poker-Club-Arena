# Executed inside the existing real PG17 boundary fixture, with q/as_user/uid/club.
preimages=json.loads((F/'enhancement-preimages.json').read_text())
# A real PostgreSQL producer runs verbatim; only the hosted transport is recorded.
q("CREATE SCHEMA realtime; CREATE TABLE public.scope_signal_fixture(topic text,event text,payload jsonb,private boolean); CREATE FUNCTION realtime.send(payload jsonb,event text,topic text,private boolean) RETURNS void LANGUAGE sql AS $$INSERT INTO public.scope_signal_fixture VALUES(topic,event,payload,private)$$;")
q("CREATE TABLE game_management_events(sequence bigserial PRIMARY KEY,event_id uuid UNIQUE DEFAULT gen_random_uuid(),event_type text,scope_kind text,scope_id uuid,club_id uuid,union_id uuid,recipient_id uuid,entity_type text,entity_id uuid,command_id uuid,actor_id uuid,payload jsonb,created_at timestamptz DEFAULT now()); ALTER TABLE game_management_events ENABLE ROW LEVEL SECURITY; CREATE POLICY own ON game_management_events FOR SELECT TO authenticated USING(recipient_id=auth.uid()); GRANT SELECT ON game_management_events TO authenticated;")
q("""CREATE FUNCTION fn_emit_game_management_event(p_event_type text,p_club_id uuid DEFAULT NULL,p_union_id uuid DEFAULT NULL,p_recipient_id uuid DEFAULT NULL,p_entity_type text DEFAULT NULL,p_entity_id uuid DEFAULT NULL,p_command_id uuid DEFAULT NULL,p_payload jsonb DEFAULT '{}') RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
INSERT INTO game_management_events(event_type,scope_kind,scope_id,club_id,union_id,recipient_id,entity_type,entity_id,command_id,actor_id,payload)
VALUES(p_event_type,CASE WHEN p_union_id IS NULL THEN 'club' ELSE 'union' END,COALESCE(p_union_id,p_club_id),p_club_id,p_union_id,p_recipient_id,p_entity_type,p_entity_id,p_command_id,auth.uid(),p_payload)$$;""")
q('SET check_function_bodies=off;'+next(x['definition'] for x in preimages if x['proname']=='fn_emit_management_access_event'))
q("CREATE TRIGGER scope_event AFTER INSERT OR UPDATE OR DELETE ON club_members FOR EACH ROW EXECUTE FUNCTION fn_emit_management_access_event();")
# Capture the true preimage for the optimized lookup, including its active-edge dependency.
for name in ['fn_club_active_cashier_edges','fn_club_is_in_downline']:
 q(next(x['definition'] for x in preimages if x['proname']==name))
for n,name in [(1,'Owner'),(3,'Source Agent'),(6,'Destination Agent'),(7,'Player Seven'),(8,'Player Eight')]:
 q(f"INSERT INTO profiles(id,alias,username) VALUES('{uid(n)}','{name}','fixture{n}');")
enhancement=next((ROOT/'supabase/migrations').glob('*_agent_transfer_review_history_and_scope_events.sql')).read_text()
q(enhancement.replace('COMMIT;',"DO $$BEGIN RAISE EXCEPTION 'enhancement_rollback';END$$;COMMIT;"),'enhancement_rollback')
assert q("SELECT to_regprocedure('fn_preview_club_assignment(uuid,uuid[],uuid,uuid)') IS NULL;")=='t'
q(enhancement)
q(enhancement,'already exists')
# 20261222035517: the review token covers the move, not the whole club.
scoped=next((ROOT/'supabase/migrations').glob('*_a_member_move_is_refused_only_when_that_move_changed.sql')).read_text()
# This fixture models member moves only, so only that probe can run here; the
# ledger and dispute probes run on production's full schema in the rehearsal.
for name in ['fn_my_wallet_ledger','fn_dispute_submit_receipt_core_20261006']:
 start=scoped.index('-- @probe-for: public.'+name); end=scoped.index('END $probe$;',start)+len('END $probe$;')
 scoped=scoped[:start]+scoped[end:]
assert scoped.count('@probe-for')==1
q('SET check_function_bodies=off;'+scoped)
q('SET check_function_bodies=off;'+scoped)
for n in [2,3,4,7]:
 for query in [f"SELECT fn_preview_club_assignment('{club}',ARRAY['{uid(7)}'::uuid],'{uid(6)}');",f"SELECT fn_club_assignment_history('{club}');",f"SELECT fn_apply_reviewed_club_assignment('{club}',ARRAY['{uid(7)}'::uuid],'{uid(6)}','{uid(1200)}','x');"]:
  q(as_user(n,query),'not_authorised')
preview_call=f"SELECT fn_preview_club_assignment('{club}',ARRAY['{uid(7)}'::uuid],'{uid(6)}','{uid(3)}');"
review=json.loads(q(as_user(1,preview_call)))
assert review['members'][0]['name']=='Player Seven' and review['members'][0]['source_name']=='Source Agent'
assert review['destination']['name']=='Destination Agent' and review['selected_count']==review['affected_count']==1
q(f"UPDATE club_members SET chip_balance=COALESCE(chip_balance,0)+1 WHERE club_id='{club}' AND user_id='{uid(7)}';")
assert json.loads(q(as_user(1,preview_call)))['review_token']==review['review_token'],'A chip-only update invalidated the hierarchy review'
token=lambda:json.loads(q(as_user(1,preview_call)))['review_token']
# Player Eight is nobody's downline here and reports to no one in this move:
# leaving, returning and being reassigned must not refuse somebody else's move.
q(f"UPDATE profiles SET status='deleted' WHERE id='{uid(8)}';")
assert token()==review['review_token'],'An unrelated deleted member refused this move'
q(f"UPDATE profiles SET status=NULL WHERE id='{uid(8)}';")
q(f"UPDATE club_members SET status='banned' WHERE club_id='{club}' AND user_id='{uid(8)}';")
assert token()==review['review_token'],'An unrelated status change refused this move'
q(f"UPDATE club_members SET status='active' WHERE club_id='{club}' AND user_id='{uid(8)}';")
q(f"INSERT INTO club_members(club_id,user_id,role,status) VALUES('{club}','{uid(9)}','player','active');")
assert token()==review['review_token'],'An unrelated join refused this move (production, 2026-12-22 02:54:57 UTC)'
q(f"DELETE FROM club_members WHERE club_id='{club}' AND user_id='{uid(9)}';")
q(as_user(1,f"SELECT fn_reassign_club_members('{club}',ARRAY['{uid(8)}'::uuid],'{uid(6)}','{uid(1201)}');"))
assert token()==review['review_token'],'A sibling joining the destination refused this move'
# Everything the move does read still invalidates it.
for change,undo,why in [
 (f"UPDATE club_members SET agent_id='{uid(7)}' WHERE club_id='{club}' AND user_id='{uid(8)}'",f"UPDATE club_members SET agent_id='{uid(6)}' WHERE club_id='{club}' AND user_id='{uid(8)}'",'a new downline member'),
 (f"UPDATE club_members SET agent_id=NULL WHERE club_id='{club}' AND user_id='{uid(6)}'",f"UPDATE club_members SET agent_id='{uid(2)}' WHERE club_id='{club}' AND user_id='{uid(6)}'",'a moved destination'),
 (f"UPDATE club_members SET role='super_agent' WHERE club_id='{club}' AND user_id='{uid(6)}'",f"UPDATE club_members SET role='agent' WHERE club_id='{club}' AND user_id='{uid(6)}'",'a re-ranked destination'),
 (f"UPDATE club_members SET status='banned' WHERE club_id='{club}' AND user_id='{uid(2)}'",f"UPDATE club_members SET status='active' WHERE club_id='{club}' AND user_id='{uid(2)}'",'a changed upline of the destination'),
]:
 q(change+';'); assert token()!=review['review_token'],why+' did not invalidate the review'
 q(undo+';'); assert token()==review['review_token'],why+' could not be undone'
# A change inside the move after preview must refuse and move nobody.
q(f"UPDATE club_members SET agent_id='{uid(7)}' WHERE club_id='{club}' AND user_id='{uid(8)}';")
apply=f"SELECT fn_apply_reviewed_club_assignment('{club}',ARRAY['{uid(7)}'::uuid],'{uid(6)}','{uid(1202)}','{review['review_token']}','{uid(3)}');"
q(as_user(1,apply),'assignment_review_changed_preview_again')
assert q(f"SELECT agent_id='{uid(3)}' FROM club_members WHERE user_id='{uid(7)}';")=='t'
q(f"UPDATE club_members SET agent_id='{uid(6)}' WHERE club_id='{club}' AND user_id='{uid(8)}';")
review2=json.loads(q(as_user(1,preview_call)))
apply=apply.replace(review['review_token'],review2['review_token'])
# An empty wallet is zero, never unknown: no agents row, and an owner with no membership row.
q('''CREATE TABLE IF NOT EXISTS chip_transactions(id uuid,created_at timestamptz,amount numeric,transaction_type text,notes text,metadata jsonb,is_reversed boolean,from_user_id uuid,to_user_id uuid,club_id uuid);
CREATE TABLE IF NOT EXISTS chip_ledger(id uuid,created_at timestamptz,amount numeric,category text,description text,from_type text,to_type text,from_entity_id uuid,to_entity_id uuid,status text,club_id uuid);''')
wallet=lambda n:json.loads(q(as_user(n,f"SELECT fn_my_wallet_ledger('{club}');")))['balances']
q(f"UPDATE club_members SET chip_balance=12.5 WHERE club_id='{club}' AND user_id='{uid(1)}'; DELETE FROM agents WHERE club_id='{club}' AND user_id='{uid(1)}';")
assert {k:float(v) for k,v in wallet(1).items()}=={'player_wallet':12.5,'agent_wallet':0,'promo_wallet':0}
q(f"UPDATE club_members SET status='removed' WHERE club_id='{club}' AND user_id='{uid(1)}';")
assert {k:float(v) for k,v in wallet(1).items()}=={'player_wallet':0,'agent_wallet':0,'promo_wallet':0}
q(f"UPDATE club_members SET status='active' WHERE club_id='{club}' AND user_id='{uid(1)}';")
# One open dispute per target in ONE club; the same words in another club are another dispute.
other=uid(101)
q(f'''CREATE TABLE disputes(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),submitted_by uuid,submitter_name text,target_type text,target_id text,club_id uuid,amount numeric(15,2),reason text,status text);
CREATE FUNCTION fn_is_club_member_uid(c uuid) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
CREATE FUNCTION fn_is_club_admin_uid(c uuid) RETURNS boolean LANGUAGE sql AS $$SELECT false$$;
CREATE FUNCTION fn_player_display_name(u uuid) RETURNS text LANGUAGE sql AS $$SELECT 'Fixture'$$;
INSERT INTO clubs(id,name,owner_id) VALUES('{other}','Other Club','{uid(1)}');''')
dispute=lambda c:json.loads(q("SET request.jwt.claim.sub='"+uid(7)+f"';SELECT fn_dispute_submit_receipt_core_20261006('cashout_request','general','{c}',5,'why');"))
assert dispute(club)['ok'] is True and dispute(club)['reason']=='already_open'
assert dispute(other)['ok'] is True and dispute(other)['reason']=='already_open'
# 92 accounting days hold an extra hour across the November clock change.
span=lambda a,b:f"SELECT fn_cashier_statement_filters('{a} 00:00 America/Los_Angeles','{b} 00:00 America/Los_Angeles','{{}}')->>'wallet';"
assert q(span('2026-09-01','2026-12-02'))=='any'
q(span('2026-09-01','2026-12-03'),'limited to 92 days')
q(span('2026-01-15','2026-04-18'),'limited to 92 days')
q('TRUNCATE game_management_events,scope_signal_fixture;')
receipt=json.loads(q(as_user(1,apply)));assert receipt['success'] and receipt['moved']==1
assert json.loads(q(as_user(1,apply)))['replayed'] is True
assert q(f"SELECT count(*) FROM club_assignment_operations WHERE id='{uid(1202)}' AND review_snapshot->>'review_token'='{review2['review_token']}';")=='1'
signals=json.loads(q("SELECT jsonb_agg(jsonb_build_object('topic',topic,'event',event,'payload',payload,'private',private)) FROM scope_signal_fixture;"))
assert len(signals)==len({x['topic'] for x in signals})
assert {x['topic'] for x in signals} >= {'profile-account:'+uid(3),'profile-account:'+uid(6)}
assert 'profile-account:'+uid(8) not in {x['topic'] for x in signals}
for signal in signals:
 assert signal['event']=='account_changed' and signal['private'] is True
 assert signal['topic']=='profile-account:'+signal['payload']['user_id']
 assert signal['payload']=={'user_id':signal['payload']['user_id'],'club_id':club,'reason':'member_scope_changed','domains':[]}
# Prior and new uplines get one recipient-only generic event, even if a row repeats in a bulk transaction.
for viewer in [3,6]:
 assert q(as_user(viewer,"SELECT count(*) FROM game_management_events WHERE payload->>'reason'='member_scope_changed';"))=='1'
 assert q(as_user(viewer,"SELECT bool_and(NOT (payload ? 'members') AND actor_id IS NULL) FROM game_management_events WHERE payload->>'reason'='member_scope_changed';"))=='t'
assert q(as_user(8,"SELECT count(*) FROM game_management_events;"))=='0'
q(f"BEGIN;UPDATE club_members SET status='approved' WHERE club_id='{club}' AND user_id='{uid(7)}'; UPDATE club_members SET status='active' WHERE club_id='{club}' AND user_id='{uid(7)}'; COMMIT;")
assert q(f"SELECT count(*) FROM game_management_events WHERE recipient_id='{uid(6)}' AND payload->>'reason'='member_scope_changed';")=='2'
assert q(f"SELECT count(*) FROM scope_signal_fixture WHERE topic='profile-account:{uid(6)}';")=='2'
history=json.loads(q(as_user(1,f"SELECT fn_club_assignment_history('{club}','Player Seven');")))
assert any(row['operation_id']==uid(1202) and row['review']['members'][0]['name']=='Player Seven' for row in history['rows'])
first=json.loads(q(as_user(1,f"SELECT fn_club_assignment_history('{club}','','NULL'::timestamptz,NULL,1);".replace("'NULL'::timestamptz","NULL"))))
assert len(first['rows'])==2 and first['page_size']==1
last=first['rows'][0]
next_page=json.loads(q(as_user(1,f"SELECT fn_club_assignment_history('{club}','','{last['created_at']}','{last['operation_id']}',1);")))
assert all(row['operation_id']!=last['operation_id'] for row in next_page['rows'])
q("SET ROLE anon;SELECT fn_club_assignment_history('"+club+"');",'permission denied')
print('PASS: reviewed assignment, chip-stable/stale hierarchy review, immutable replay, staff-only searchable keyset history, rollback and generic recipient-only immediate scope events')
