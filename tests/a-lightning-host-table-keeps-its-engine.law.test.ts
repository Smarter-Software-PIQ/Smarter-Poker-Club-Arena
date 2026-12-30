/**
 * LAW: A LIGHTNING GAME'S HOST TABLE KEEPS ITS ENGINE, AND A FINISHED HAND IS NOT GIVEN UP
 * WHILE NO ENGINE COULD SETTLE IT (2026-12-30, migration 20261230231641).
 *
 * Every Lightning hand binds to its game's front table and settles under that table's engine
 * lease, while its players sit at any table of the game. Discovery listed only tables with a
 * chair taken, so at 01:18 Chicago the idle sweep released a front table with five hands in play.
 * Two finished hands were then asked for eight times with no engine to settle them, and voided.
 *
 * The behaviour is proved on PostgreSQL by scripts/ci/test-a-lightning-host-table-keeps-its-engine.py,
 * which fails on the bodies of that day. This reads the newest body in the migrations, so a later
 * redefinition from an older copy is refused, and the engine's side of the contract.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sliceMethod } from './helpers/sourceWindow';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const migrations = readdirSync(resolve(ROOT, 'supabase/migrations'))
  .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f >= '20261230231641')
  .sort();

/** The newest body of a function, comments removed. */
function newestBody(name: string): string {
  const definition = new RegExp(
    `CREATE(?: OR REPLACE)? FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?AS (\\$\\w*\\$)([\\s\\S]*?)\\1`,
    'gi'
  );
  let body = '';
  for (const file of migrations) {
    for (const match of read(`supabase/migrations/${file}`).matchAll(definition)) body = match[2];
  }
  return body.replace(/--.*$/gm, '').replace(/\s+/g, ' ');
}

describe('a Lightning host table keeps its engine', () => {
  const body = newestBody('public.cash_tables_needing_engine');

  it('is listed while the pool of its game is open, though nobody sits at it', () => {
    expect(body).toMatch(/fn_cash_cluster_front_table\(/);
    expect(body).toMatch(/lightning_pool_session \w+ WHERE \w+\.exited_at IS NULL/);
  });

  it('is listed while a hand bound to it is still to be settled', () => {
    expect(body).toMatch(/host_table_id/);
    expect(body).toMatch(/state IN \('dealing', 'settling'\)/);
  });

  it('answers one player, which the idle sweep keeps and no deal threshold reaches', () => {
    expect(body).toMatch(/SELECT t\.id, 1::bigint, 0::bigint/);
    const server = read('server/src/GameServer.ts');
    const sweep = sliceMethod(server, 'async sweepIdleCashTables(');
    expect(sweep).toMatch(/\(seatedCounts\.get\(id\) \?\? 0\) === 0 &&/);
    expect(server).toMatch(/await this\.sweepIdleCashTables\(Date\.now\(\), seatedCounts\)/);
    expect(server).toMatch(/\(seatedCounts\.get\(id\) \?\? 0\) >= engine\.dealThreshold\(\)/);
  });
});

describe('a finished hand waits for an engine that can settle it', () => {
  const body = newestBody('smarter_private.lightning_kept_hands_due');

  it('is asked for, and the ask counted, only under a live lease on its host table', () => {
    const guard = body.indexOf('CONTINUE WHEN v_frozen OR NOT v_engine;');
    expect(body).toMatch(/v_engine := EXISTS \(SELECT 1 FROM public\.engine_table_leases/);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf('v_offer := v_offer ||'));
    expect(guard).toBeLessThan(body.indexOf('offers = u.offers + 1'));
  });

  it('is not held for ever when no engine comes', () => {
    expect(body).toMatch(
      /NOT v_frozen AND NOT v_engine AND v_now >= GREATEST\(k\.deadline_at, k\.kept_at \+ interval '15 minutes'\)/
    );
  });
});

it('the PostgreSQL proof runs on every migration pull request', () => {
  expect(read('.github/workflows/migration-pg17-proofs.yml')).toContain(
    'run: python3 -B scripts/ci/test-a-lightning-host-table-keeps-its-engine.py'
  );
});
