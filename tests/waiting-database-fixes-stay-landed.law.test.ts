/**
 * FOUR FIXES THAT WAITED IN OPEN PULL REQUESTS STAY LANDED (2026-12-31).
 *
 * Reads the NEWEST definition of each function, so a later migration that
 * copies an older body fails here instead of in production.
 * Why each broke: docs/changelog/2026-12-31-four-waiting-database-fixes-land.md
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const DIR = join(ROOT, 'supabase/migrations');
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort()
  .reverse();

/** The newest body of a function, without its comments. */
function newest(name: string): string {
  const head = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${name}\\s*\\(`,
    'i'
  );
  for (const file of files) {
    const sql = readFileSync(join(DIR, file), 'utf8');
    const at = sql.search(head);
    if (at < 0) continue;
    const rest = sql.slice(at);
    const tag = /\bAS\s+(\$\w*\$)/i.exec(rest);
    if (!tag) throw new Error(`${file} defines ${name} without a dollar-quoted body`);
    const start = tag.index + tag[0].length;
    return rest
      .slice(start, rest.indexOf(tag[1], start))
      .replace(/--[^\n]*/g, '')
      .replace(/\s+/g, ' ');
  }
  throw new Error(`no migration defines ${name}`);
}

describe('a tournament cutoff never holds the wallet every cash hand writes', () => {
  const body = newest('fn_ca_fund_free_buy_at_cutoff_locked');
  const leg = body.indexOf('INSERT INTO public.chip_ledger');
  const debit = body.indexOf('UPDATE public.union_wallets SET promo_wallet = promo_wallet - v_due');
  it('posts the leg and its grants before it takes the union wallet row', () => {
    expect(leg).toBeGreaterThan(0);
    expect(debit).toBeGreaterThan(leg);
  });
  it('keeps the guarded debit and the same refusal', () => {
    expect(body).toContain('AND promo_wallet >= v_due;');
    expect(body.lastIndexOf('Midway promo funds cannot fund this Free Buy')).toBeGreaterThan(debit);
  });
  it('waits for that row in attempts shorter than the deadlock check', () => {
    expect(body).toContain("set_config('lock_timeout', '400ms', true)");
  });
});

describe('a cash session belongs to one game', () => {
  const open = newest('fn_cash_session_open');
  it('finds the session it returns from by game, not by stakes', () => {
    expect(open).toContain('s.cluster_id = v_t.cluster_id');
    expect(open).toContain('s.cluster_id IS NULL AND s.table_id = p_table_id');
    expect(open).not.toContain('s.sb IS NOT DISTINCT FROM v_t.small_blind');
  });
  it('writes one rejoin row per player and game at a time', () => {
    const close = newest('fn_cash_session_close');
    const lock = close.indexOf("hashtextextended('cash_rejoin:'");
    expect(lock).toBeGreaterThan(0);
    expect(close.indexOf('FROM public.cash_rejoin_constraints')).toBeGreaterThan(lock);
  });
});

describe('the buy-in window is told what it draws', () => {
  it('returns every expiry field the client reads', () => {
    const client = readFileSync(join(ROOT, 'src/lib/cashBuyIn.ts'), 'utf8');
    const body = newest('fn_cash_effective_buyin');
    for (const field of ['floor_expires_at', 'floor_remaining_seconds']) {
      expect(client).toContain(`d.${field}`);
      expect(body).toContain(`'${field}',`);
    }
  });
});

describe('the promo runway counts only income that recurs', () => {
  it('reports one-time returns apart from income', () => {
    const body = newest('fn_sp_midway_free_buy_watch');
    expect(body).toContain("credit.kind = 'recurring' THEN l.amount");
    expect(body).toContain("starts_with(l.idempotency_key, 'promo_reverse:')");
    expect(body).toContain("'discretionary_principal_returns_7d', v_discretionary_principal7");
  });
});
