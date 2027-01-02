import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { carriedPast } from './helpers/laterBodies';
import { migrationCorpus } from './helpers/migrationCorpus';
import { newestFunction } from './helpers/promoRulesToday';

/**
 * LAW: PAY THAT ARRIVES AFTER THE ROLE HAS ENDED REACHES A WALLET THE PERSON CAN OPEN.
 *
 * On January 2, 2027, 65 people who had been made players before their last payout held 46,179.32 chips in agent
 * wallets no screen shows a player. 20270102111433 moved that pay inside the payout itself, and its behaviour is
 * proved on PostgreSQL by scripts/ci/fixtures/rakeback-cascade-real-runner/former-agent-wallet.py. That proof installs
 * the one migration, so a later file that rewrites either function without the step would still pass it. This takes
 * both bodies as production had them before that migration and carries every migration since onto them.
 *
 * Registry: docs/laws.d/a-former-agents-pay-reaches-a-wallet-they-can-open.md
 */
const before = JSON.parse(
  readFileSync(
    join(__dirname, '../scripts/ci/fixtures/rakeback-cascade-real-runner/former-agent-wallet.json'),
    'utf8'
  )
) as Record<string, string>;
const FIX = '20270102111433';
const fix = migrationCorpus().find((m) => m.name.startsWith(FIX))!.sql;
const plain = (sql: string) => sql.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');

/** The function as the migrations leave it today: the fix's own replacements, then every later change. */
const today = (signature: string) => {
  let body = before[signature];
  for (const [, , , was, now] of fix.matchAll(
    /(\$o(\d)\$)([\s\S]*?)\1,\s*\$n\2\$([\s\S]*?)\$n\2\$/g
  ))
    body = body.split(was).join(now);
  const installed = fix
    .split('\n')
    .find((line) => line.startsWith('-- @live-proof: md5') && line.includes(`'${signature}'`))!;
  // Exactly the body production was proved to run after it.
  expect(installed).toContain(`'${createHash('md5').update(body).digest('hex')}'`);
  return plain(carriedPast(FIX, signature.match(/\.(\w+)\(/)![1], body));
};

it('the payout moves what a former agent is left with, after every player below was paid', () => {
  const body = today('smarter_private.weekly_payout_finalize(uuid)');
  const moved = body.indexOf('PERFORM smarter_private.former_agent_wallet_to_player(');
  expect(moved, 'the payout no longer moves it').toBeGreaterThan(0);
  expect(moved).toBeGreaterThan(body.indexOf('weekly_payout_reserve_not_released'));
  expect(moved, 'before the run is released').toBeLessThan(body.indexOf("SET phase='released'"));
  // Everybody the run paid into an agent wallet or from one, who is a player now.
  const who = body.slice(0, moved);
  expect(who).toMatch(/agent_commission_settlements a WHERE a\.period_start ?= ?r\.period_start/);
  expect(who).toMatch(/m\.role ?= ?'player'/);
  // One that cannot be moved is filed, never silent.
  expect(body).toContain("p_source=>'weekly-close:former_agent_wallet'");
});

it('the move ends in the player wallet of the same club', () => {
  const body = plain(newestFunction('smarter_private.former_agent_wallet_to_player'));
  expect(body).toContain('SET agent_wallet_balance = agent_wallet_balance - v_amount');
  expect(body).toContain('SET chip_balance = COALESCE(chip_balance, 0) + v_amount');
});

it('a ticket a former agent cancels is not refunded to the agent wallet', () => {
  const body = today('public.fn_cancel_tournament_ticket(uuid)');
  const credit = body.indexOf('agent_wallet_balance=COALESCE(agent_wallet_balance,0)+');
  expect(credit).toBeGreaterThan(0);
  expect(body.slice(body.lastIndexOf('ELSIF', credit), credit)).toMatch(
    /NOT EXISTS\(SELECT 1 FROM public\.club_members m WHERE [^)]*m\.role='player'\)/
  );
});
