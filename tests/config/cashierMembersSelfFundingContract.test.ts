import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// The live cashier contract accepts exactly the committed agent self-funding
// definition of fn_club_cashier_members as its successor, read the same way
// pg_get_functiondef prints it.
it('certifies the installed agent self-funding cashier member list', () => {
  const migration = readFileSync(
    'supabase/migrations/20261021172828_agent_wallet_can_fund_own_player_wallet.sql',
    'utf8'
  );
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.fn_club_cashier_members(');
  expect(start).toBeGreaterThanOrEqual(0);
  const definition = migration.slice(start);
  const tag = definition.match(/\bAS (\$[A-Za-z0-9_]*\$)/)!;
  const end = definition.indexOf(tag[1], tag.index! + tag[0].length) + tag[1].length;
  const installed = createHash('md5')
    .update(definition.slice(0, end) + '\n')
    .digest('hex');
  const contract = readFileSync(
    'scripts/verification-harness/cashier-release-contract.sql',
    'utf8'
  );
  const entry = contract.match(
    /'signature', 'public\.fn_club_cashier_members\(uuid\)',([\s\S]*?)\n {4}\)/
  )?.[1];
  expect(entry).toBeDefined();
  expect(entry).toContain("'hash', '052a7ade475196368af0e465417f23eb'");
  expect(entry).toContain(`'replacement_hash', '${installed}'`);
  const portrait = readFileSync(
    'supabase/migrations/20261220150019_cashier_players_use_the_poker_portrait.sql',
    'utf8'
  );
  const expected = definition
    .slice(0, end)
    .replace(
      "coalesce(nullif(btrim(pr.avatar_url), ''),\n                  nullif(btrim(pr.arena_avatar_url), ''), '')::text",
      "coalesce(btrim(pr.arena_avatar_url), '')::text"
    );
  expect(portrait).toContain(expected);
  const hash = createHash('md5')
    .update(expected + '\n')
    .digest('hex');
  expect(entry).toContain(`'portrait_successor_hash', '${hash}'`);
  // The listed-player filter is the only later change to this definition.
  const active = 'AND public.fn_cashier_member_is_active(cm.club_id, cm.user_id)';
  expect(expected.split(active)).toHaveLength(2);
  const listed = expected.replace(
    active,
    active +
      ' AND (cm.user_id = v_actor OR public.fn_ca_listed_player(cm.user_id) OR NOT public.fn_ca_listed_player(v_actor))'
  );
  const listedHash = createHash('md5')
    .update(listed + '\n')
    .digest('hex');
  expect(entry).toContain(`'listed_successor_hash', '${listedHash}'`);
  expect(contract).toContain("WHERE version = '20261220150019'");
});
