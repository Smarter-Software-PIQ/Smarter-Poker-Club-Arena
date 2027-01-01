/**
 * WHAT A MEMBER BOUGHT IS READ BY INDEX, NEVER FROM HIS WHOLE HISTORY (2026-12-26).
 *
 * fn_ca_net_deposits and fn_ca_unplayed_cashouts pick a member's deposits and
 * claims out of chip_ledger by a literal category list. PostgreSQL may use the
 * two partial indexes of 20261226071135 only while it can prove every list from
 * the index predicate, so a category added to a function and not to its index
 * silently brings back the whole-history read: 5,947 rows and 6.8 s to find 4,
 * asked while a buy-in, an entry or an add-on waits.
 *
 * To add a category: build a new index with it CONCURRENTLY in the same change.
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const strip = (sql: string) => sql.replace(/--.*$/gm, '');
const words = (list: string) => [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();

const newestBody = (fn: string): string => {
  let body = '';
  const head = new RegExp(`CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+public\\.${fn}\\s*\\(`, 'gi');
  for (const { sql } of migrationCorpus()) {
    if (!sql.includes(fn)) continue;
    for (const found of sql.matchAll(head)) {
      const rest = sql.slice(found.index);
      const tag = /\bAS\s+(\$\w*\$)/i.exec(rest);
      if (!tag) continue;
      const from = tag.index + tag[0].length;
      body = rest.slice(from, rest.indexOf(tag[1], from));
    }
  }
  return strip(body);
};

const newestIndex = (name: string): string => {
  let statement = '';
  for (const { sql } of migrationCorpus()) {
    if (!sql.includes(name)) continue;
    const text = strip(sql);
    if (new RegExp(`DROP\\s+INDEX[^;]*\\b${name}\\b`, 'i').test(text)) statement = '';
    const made = new RegExp(`CREATE\\s+INDEX[^;]*\\b${name}\\b[^;]*;`, 'i').exec(text);
    if (made) statement = made[0].replace(/\s+/g, ' ');
  }
  return statement;
};

/** Every `category IN (...)` list in a body, split by which side it reads. */
const lists = (body: string) => {
  const all = [...body.matchAll(/category\s+IN\s*\(([^)]*)\)/gi)].map((m) => words(m[1]));
  return {
    deposits: all.filter((l) => l.includes('agent_send')),
    claims: all.filter((l) => l.includes('agent_claim')),
    all,
  };
};
const predicateOf = (index: string) => words(/category IN \(([^)]*)\)/i.exec(index)?.[1] ?? '');

const DEPOSITS = newestIndex('idx_chip_ledger_member_deposits');
const CLAIMS = newestIndex('idx_chip_ledger_member_claims');

describe("a member's deposits and claims are read by index", () => {
  it('both indexes exist, keyed by club and member and carrying the amount', () => {
    expect(DEPOSITS).toMatch(/\(club_id, to_entity_id, created_at\) INCLUDE \(amount,/);
    expect(CLAIMS).toMatch(/\(club_id, from_entity_id, created_at\) INCLUDE \(amount\)/);
    for (const index of [DEPOSITS, CLAIMS])
      expect(index).toContain("COALESCE(status, 'posted') = 'posted'");
  });

  it.each(['fn_ca_net_deposits', 'fn_ca_unplayed_cashouts'])(
    'every category list in %s stays inside its index',
    (fn) => {
      const found = lists(newestBody(fn));
      expect(found.deposits).toHaveLength(1);
      expect(found.claims).toHaveLength(1);
      // A third list would be a read neither index covers.
      expect(found.all).toHaveLength(2);
      const outside = (list: string[], index: string) =>
        list.filter((c) => !predicateOf(index).includes(c));
      expect(outside(found.deposits[0], DEPOSITS)).toEqual([]);
      expect(outside(found.claims[0], CLAIMS)).toEqual([]);
    }
  );

  it.each(['fn_ca_net_deposits', 'fn_ca_unplayed_cashouts'])(
    '%s still states the clauses the index predicates need',
    (fn) => {
      const body = newestBody(fn).replace(/\s+/g, ' ');
      expect(body).toMatch(/\bamount > 0\b/);
      expect(body.match(/COALESCE\(\w+\.status, 'posted'\) = 'posted'/g)).toHaveLength(2);
      expect(body).toMatch(/to_type IN \('club_treasury', 'agent_wallet'\)/);
    }
  );
});
