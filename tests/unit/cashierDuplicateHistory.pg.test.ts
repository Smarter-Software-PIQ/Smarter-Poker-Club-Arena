// @vitest-environment node
import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
import { PromoStory } from '../helpers/promoStory';

// Reuse cashier policy SQL, including the real agent-status and deleted-account checks.
function authority(file: string, name: string) {
  const source = readFileSync('supabase/migrations/' + file, 'utf8');
  const start = source.toLowerCase().indexOf('create or replace function public.' + name + '(');
  if (start < 0) throw new Error(name);
  const sql = source.slice(start);
  const delimiter = sql.match(/\$\w*\$/)?.[0];
  if (!delimiter || !sql.includes(delimiter + ';')) throw new Error(name);
  return sql.slice(0, sql.indexOf(delimiter + ';') + delimiter.length + 1);
}

it('refuses duplicate history after revocation and retains active cashier warnings', () => {
  const db = PromoStory.start([]);
  try {
    db.play(`
      create table clubs(id uuid primary key, owner_id uuid, name text);
      create table chip_transactions(club_id uuid, from_user_id uuid,to_user_id uuid,amount numeric,
          transaction_type text, metadata jsonb, created_at timestamptz default now());
      create or replace function auth.uid() returns uuid language sql as $$select lu('actor')$$;
      create function public.fn_caller_session_is_live() returns boolean language sql stable as
        $$select current_setting('test.live',true)::boolean$$;
      insert into clubs values (cl(),lu('boss'),'local'), (lu('other'),lu('boss'),'other');
      select l_new('actor'),l_new('target');
      update club_members set role='agent' where user_id=lu('actor');
      update club_members set agent_id=lu('actor') where user_id=lu('target');
      insert into agents(id,user_id,club_id,status) values(lu('agent-row'),lu('actor'),cl(),'suspended');
      insert into chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type) values
        (cl(),lu('boss'),lu('target'),1,'club_bank_send'),
        (cl(),lu('target'),lu('boss'),2,'club_bank_claim'),
        (cl(),lu('target'),lu('actor'),3,'agent_wallet_claim_back'),
        (lu('other'),lu('actor'),lu('target'),4,'agent_wallet_send'),
        (lu('other'),lu('boss'),lu('target'),5,'club_bank_send');
    `);
    db.play(
      authority(
        '20261010190307_deleted_accounts_cannot_receive_cashier_transfers.sql',
        'fn_cashier_member_is_active'
      )
    );
    db.play(
      authority(
        '20261004124327_cashier_authority_and_retry_keys_are_exact.sql',
        'fn_club_bank_role'
      )
    );
    db.play(
      authority('20260825183943_role_scoped_cashier_scope_and_members.sql', 'fn_club_cashier_scope')
    );
    const lookup = (direction = 'send', live = true, cross = false) =>
      db.play(`
      set role authenticated;
      set test.live='${live}';
      select amount from public.fn_duplicate_movement_guard_lookup(
        cl(),'${direction}',array[lu('target')],180,${cross}) order by amount;`);
    db.migrate('_cashier_duplicate_movement_lookup.sql');
    expect(lookup()).toBe('1'); // preimage: suspended agent can still see the owner's send
    db.migrate('_cashier_duplicate_history_follows_the_live_operator_scope.sql');
    expect(lookup()).toBe('');
    expect(lookup('claim')).toBe('');
    db.play("update agents set status='active'");
    expect(lookup()).toBe('1');
    expect(lookup('claim')).toBe('3');
    expect(lookup('send', false)).toBe('');
    expect(lookup('claim', false)).toBe('');
    expect(lookup('send', true, true)).toBe('1');
    db.play(
      "insert into club_members(club_id,user_id,role,status) values(lu('other'),lu('actor'),'admin','active')"
    );
    expect(lookup('send', true, true)).toBe('1\n4');
    db.play("update club_members set is_active=false where club_id=lu('other')");
    expect(lookup('send', true, true)).toBe('1');
    db.play("update club_members set status='removed' where user_id=lu('target')");
    expect(lookup()).toBe('');
    db.play(
      "update club_members set status='active',agent_id=lu('stranger') where user_id=lu('target')"
    );
    expect(lookup()).toBe('');
    db.play("update club_members set role='admin',status='approved' where user_id=lu('actor')");
    expect(lookup()).toBe('1');
    expect(lookup('claim')).toBe('2\n3');
    db.play("update profiles set status='deleted' where id=lu('actor')");
    expect(lookup()).toBe('');
    db.play(
      "update profiles set status='active'; update club_members set role='player' where user_id=lu('actor')"
    );
    expect(lookup()).toBe('');
    db.play(
      "delete from club_members where user_id=lu('actor'); update clubs set owner_id=lu('actor') where id=cl()"
    );
    expect(lookup()).toBe('1');
    expect(
      db.play(
        "select has_function_privilege('anon','public.fn_duplicate_movement_guard_lookup(uuid,text,uuid[],integer,boolean)','execute')"
      )
    ).toBe('f');
  } finally {
    db.stop();
  }
}, 30000);
