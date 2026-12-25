/**
 * PROMO FEE HISTORY READS BY MEMBER INDEX (2026-12-17, lane C of "Unintended Delay
 * Between Hands"; 52% of late tournament hands came right after a bust).
 *
 * process_tournament_rebuy averaged 1,184 ms (max 29.8 s) and horse late entries
 * took 3-11 s. 255 of 316 sampled slow rebuys were reading disk inside the promo fee
 * history reader: every horse entry changes its play-through grant signature, so the
 * next rebuy or entry recomputes a month of fee history (fn_ca_promo_fee_state_refresh
 * -> fn_ca_promo_shared_fee_state_live -> fn_ca_promo_fee_events and
 * fn_ca_promo_original_entry_fee_events). Those rows were reached through narrow
 * indexes and then one random heap page each: ~1,345 reads and 14 s for one horse
 * once the 2026-12-13 move to 2XL (32 GB) stopped keeping that history in memory.
 *
 * 20261217184239 builds three member-keyed covering indexes so that history is read
 * index-only from a few contiguous leaf pages. This law keeps:
 *  1. the three indexes, built CONCURRENTLY before a transaction that verifies them;
 *  2. no later migration dropping them;
 *  3. the newest reader definitions filtering by the member key each index leads with,
 *     and reading no column the index does not carry (a new column read silently turns
 *     the index-only scan back into one random heap read per row).
 *
 * Registry: docs/laws.d/promo-fee-history-reads-by-member-index.md
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const ALL = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const NAME = ALL.find((f) => f.endsWith('_promo_fee_history_reads_by_member_index.sql'));
if (!NAME) throw new Error('the promo fee history index migration is missing');
const code = (file: string): string =>
  readFileSync(join(MIGRATIONS, file), 'utf8')
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('--'))
    .join('\n');

const INDEXES: Array<[string, string, string]> = [
  [
    'idx_ca_promo_fee_receipts_member_earned_cover',
    'public.ca_promo_event_fee_consumption_receipts (club_id, player_id, earned_at)',
    'INCLUDE (charge_ledger_id, entitlement_id, gross_fee)',
  ],
  [
    'idx_tournament_refund_entitlements_user_source_cover',
    'public.tournament_refund_entitlements (user_id, source_ledger_id)',
    'INCLUDE (id, tournament_id, refund_wallet_club_id)',
  ],
  [
    'idx_accounting_tournament_fee_sources_member_charged_full_cover',
    'public.accounting_tournament_fee_sources (club_id, player_id, charged_at)',
    'INCLUDE (rake_credit, id, rake_record_id, tournament_id, source_charge_ledger_id)',
  ],
];

/** The newest CREATE OR REPLACE body of a function across all migrations. */
function newestBody(fn: string): string {
  const re = new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+public\\.${fn}\\s*\\(`, 'i');
  const files = ALL.filter((f) => re.test(code(f)));
  expect(files.length, `${fn} has no definition`).toBeGreaterThan(0);
  const sql = code(files[files.length - 1]);
  const start = sql.search(re);
  const tag = /\$[A-Za-z_]*\$/.exec(sql.slice(start));
  expect(tag, `${fn} has no dollar-quoted body`).not.toBeNull();
  const open = start + tag!.index;
  const close = sql.indexOf(tag![0], open + tag![0].length);
  expect(close, `${fn} body is not closed`).toBeGreaterThan(open);
  return sql.slice(open, close).replace(/\s+/g, ' ');
}

describe('promo fee history reads by member index', () => {
  it('builds the three covering indexes concurrently before the verifying transaction', () => {
    const sql = code(NAME);
    const flat = sql.replace(/\s+/g, ' ');
    const begin = sql.indexOf('\nBEGIN;');
    expect(begin).toBeGreaterThan(0);
    for (const [name, on, include] of INDEXES) {
      const at = sql.indexOf(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${name}`);
      expect(at, name).toBeGreaterThanOrEqual(0);
      expect(at, name).toBeLessThan(begin);
      expect(flat, name).toContain(`${name} ON ${on} ${include};`);
      expect(sql.slice(begin), name).toContain(`'${name}'`);
    }
    expect(sql.slice(begin)).toMatch(/indisvalid/);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
  });

  it('no later migration drops them', () => {
    for (const file of ALL.slice(ALL.indexOf(NAME) + 1)) {
      const sql = code(file);
      for (const [name] of INDEXES) {
        expect(sql, `${file} drops ${name}`).not.toMatch(
          new RegExp(
            `DROP\\s+INDEX\\s+(CONCURRENTLY\\s+)?(IF\\s+EXISTS\\s+)?(public\\.)?${name}\\b`,
            'i'
          )
        );
      }
    }
  });

  it('the original entry fee reader stays index-only on its member keys', () => {
    const body = newestBody('fn_ca_promo_original_entry_fee_events');
    // Member keys that lead both indexes.
    expect(body).toMatch(/fee\.club_id=p_club AND fee\.player_id=p_user/);
    expect(body).toMatch(/e\.user_id=fee\.player_id/);
    expect(body).toMatch(/e\.source_ledger_id=fee\.charge_ledger_id/);
    // Every column read from either table is carried by its index.
    const feeCols = new Set([
      'club_id',
      'player_id',
      'earned_at',
      'charge_ledger_id',
      'entitlement_id',
      'gross_fee',
    ]);
    const entCols = new Set([
      'user_id',
      'source_ledger_id',
      'id',
      'tournament_id',
      'refund_wallet_club_id',
    ]);
    for (const m of body.matchAll(/\bfee\.([a-z_]+)/g))
      expect(feeCols.has(m[1]), `fee.${m[1]}`).toBe(true);
    for (const m of body.matchAll(/\be\.([a-z_]+)/g))
      expect(entCols.has(m[1]), `e.${m[1]}`).toBe(true);
  });

  it('keeps the two ordered inputs separate so a charge cannot demand a random entitlement lookup', () => {
    const body = newestBody('fn_ca_promo_original_entry_fee_events');
    expect(body).toContain('ORDER BY fee.charge_ledger_id OFFSET 0');
    expect(body).toContain('WHERE e.user_id=p_user ORDER BY e.source_ledger_id OFFSET 0');
    expect(body).toContain('e.id=fee.entitlement_id AND e.source_ledger_id=fee.charge_ledger_id');
    expect(body).toContain('fee.earned_at>=p_from AND fee.earned_at<p_to');
  });

  it('covers the cash member and retained-clock probes without blocking the writers', () => {
    const migration = ALL.find((f) =>
      f.endsWith('_promo_play_through_member_fee_reads_during_cash_settlement.sql')
    );
    if (!migration) throw new Error('missing cash settlement history migration');
    const sql = code(migration);
    const start = sql.indexOf('\nBEGIN;');
    expect(start).toBeGreaterThan(0);
    const preamble = sql.slice(0, start).replace(/\s+/g, ' ');
    const later = ALL.filter((f) => f > migration)
      .map(code)
      .join('\n');
    for (const [name, definition] of [
      ['ca_promo_hand_accepted_cover', 'ca_promo_cash_hand_clocks (hand_id) INCLUDE (accepted_at)'],
      [
        'ca_promo_member_rake_history_cover',
        'rake_attributions (player_id, club_id, created_at) INCLUDE (hand_id, rake_amount)',
      ],
    ]) {
      expect(preamble).toContain(
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS ' + name + ' ON public.' + definition
      );
      expect(sql.slice(start)).toContain("'public." + name + "'::regclass");
      expect(later).not.toMatch(new RegExp('DROP\\s+INDEX[^;]*\\b' + name + '\\b', 'i'));
    }
    const body = newestBody('fn_ca_promo_fee_events');
    const member = body.slice(
      body.indexOf('FROM public.rake_attributions a'),
      body.indexOf('SELECT by_clock.')
    );
    expect(member).toMatch(/h\.hand_id=a\.hand_id/);
    expect(member).toMatch(/a\.player_id=p_user AND a\.club_id=p_club AND a\.created_at>=/);
  });

  it('the tournament fee sources CTE stays index-only on its member keys', () => {
    const body = newestBody('fn_ca_promo_fee_events');
    const cte = body.slice(
      body.indexOf('sources AS MATERIALIZED'),
      body.indexOf('unregistered AS MATERIALIZED')
    );
    expect(cte).toMatch(/FROM public\.accounting_tournament_fee_sources s/);
    expect(cte).toMatch(
      /s\.club_id=p_club AND s\.player_id=p_user AND s\.charged_at>=p_from AND s\.charged_at<p_to/
    );
    const cols = new Set([
      'club_id',
      'player_id',
      'charged_at',
      'rake_credit',
      'id',
      'rake_record_id',
      'tournament_id',
      'source_charge_ledger_id',
    ]);
    const reads = [...cte.matchAll(/\bs\.([a-z_]+)/g)].map((m) => m[1]);
    expect(reads.length).toBeGreaterThan(0);
    for (const c of reads) expect(cols.has(c), `s.${c}`).toBe(true);
  });
});
