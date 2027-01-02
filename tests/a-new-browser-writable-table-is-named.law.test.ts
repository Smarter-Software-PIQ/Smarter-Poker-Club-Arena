import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

/**
 * LAW: A TABLE THE BROWSER CAN WRITE IS NAMED, AND NOTHING OF VALUE IS DECIDED FROM IT (2027-01-02).
 *
 * A new table in public is open to browser roles by default, and only its row rules stand in front. On January 2 a few
 * tables that decide something for a player turned out to be writable by that player: each policy was right that the
 * row was his own, and nobody had asked who reads it. So the question is asked when the table is opened:
 * scripts/ci/browser-writable-tables.json names every such table, and for the ones something of value reads, what
 * decides the value.
 *
 * This reads Club Arena's migrations. Tables opened by another repository's migrations are not seen here.
 *
 * Registry: docs/laws.d/a-new-browser-writable-table-is-named.md
 */
const REGISTER = JSON.parse(
  readFileSync(join(__dirname, '../scripts/ci/browser-writable-tables.json'), 'utf8')
) as {
  serverWritten: Record<string, string>;
  trustedWith: Record<string, string>;
  browserWritable: string[];
};
/** The register was read from production after this version. */
const SINCE = '20270102171647';

const BROWSER = /\b(anon|authenticated|public)\b/i;
const VALUE =
  /\b(add_diamonds_to_balance|award_diamonds\w*|fn_credit_and_log|atomic_credit_wallet_and_log)\s*\(|\bSET\s+[^;]*\b(chip_balance|diamond_balance|vip_expires_at|agent_wallet_balance)\s*=/i;
const plain = (sql: string) => sql.replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ');
const table = (name: string) => name.replace(/"/g, '').replace(/^public\./i, '');

/** Tables a file opens to browser writes: by a policy, by a grant, or by having no row rules at all. */
export function opened(source: string): string[] {
  // Words inside a quoted message are not statements.
  const sql = plain(source).replace(/'(?:[^']|'')*'/g, "''");
  const found = new Set<string>();
  for (const [, on, rest] of sql.matchAll(
    /CREATE POLICY (?:"[^"]+"|\w+) ON ((?:\w+\.)?"?\w+"?)([^;]*);/gi
  )) {
    if (/\.\w/.test(on) && !/^public\./i.test(on)) continue;
    if (/\bAS RESTRICTIVE\b/i.test(rest) || /\bFOR SELECT\b/i.test(rest)) continue;
    const to = / TO ([\w, ]+?)(?= USING| WITH CHECK|$)/i.exec(rest)?.[1];
    if (to && !BROWSER.test(to)) continue;
    if (/(USING|WITH CHECK) ?\( ?false ?\)/i.test(rest) && !/auth\./i.test(rest)) continue;
    found.add(table(on));
  }
  for (const [, rights, on, to] of sql.matchAll(
    /GRANT ([^;]*?) ON (?:TABLE )?((?:public\.)?"?\w+"?(?: ?, ?(?:public\.)?"?\w+"?)*) TO ([^;]*);/gi
  )) {
    if (!/\b(INSERT|UPDATE|DELETE|ALL)\b/i.test(rights) || !BROWSER.test(to)) continue;
    for (const name of on.split(',')) found.add(table(name.trim()));
  }
  for (const [, name] of sql.matchAll(
    /CREATE TABLE (?:IF NOT EXISTS )?((?:public\.)?"?\w+"?) ?\(/gi
  )) {
    const own = table(name);
    const guarded = new RegExp(
      `ALTER TABLE (?:ONLY )?(?:public\\.)?"?${own}"? ENABLE ROW LEVEL SECURITY|REVOKE [^;]* ON (?:TABLE )?[^;]*\\b${own}\\b[^;]* FROM [^;]*authenticated`,
      'i'
    );
    if (!guarded.test(sql)) found.add(own);
  }
  return [...found];
}

/** Functions a file writes that pay or credit somebody, with the tables they read. */
export function paidFrom(source: string, tables: string[]): { name: string; reads: string[] }[] {
  return plain(source)
    .split(/(?=CREATE (?:OR REPLACE )?FUNCTION )/i)
    .filter((part) => /^CREATE (OR REPLACE )?FUNCTION /i.test(part) && VALUE.test(part))
    .map((part) => ({
      name: /FUNCTION (?:\w+\.)?"?(\w+)/i.exec(part)![1],
      reads: tables.filter((t) =>
        new RegExp(`\\b(FROM|JOIN) (?:ONLY )?(?:public\\.)?"?${t}"?\\b`, 'i').test(part)
      ),
    }))
    .filter((f) => f.reads.length > 0);
}

const later = migrationCorpus().filter((m) => m.name.slice(0, 14) > SINCE);

describe('the register', () => {
  it('names each table once, and says what decides the value where something of value reads it', () => {
    const names = [
      ...Object.keys(REGISTER.serverWritten),
      ...Object.keys(REGISTER.trustedWith),
      ...REGISTER.browserWritable,
    ];
    expect(new Set(names).size).toBe(names.length);
    for (const [name, why] of Object.entries({
      ...REGISTER.serverWritten,
      ...REGISTER.trustedWith,
    }))
      expect(why.length, name).toBeGreaterThan(15);
  });
});

describe('later migrations', () => {
  it('open to the browser only a table the register names', () => {
    const named = new Set([...Object.keys(REGISTER.trustedWith), ...REGISTER.browserWritable]);
    const unnamed = later.flatMap((m) =>
      opened(m.sql)
        .filter((t) => !named.has(t))
        .map((t) => `${m.name}: ${t}`)
    );
    expect(
      unnamed,
      'name it in scripts/ci/browser-writable-tables.json after answering who reads it, or let the server write it'
    ).toEqual([]);
  });

  it('pay nobody from a table a player writes himself', () => {
    const found = later.flatMap((m) =>
      paidFrom(m.sql, REGISTER.browserWritable).map(
        (f) => `${m.name}: ${f.name} reads ${f.reads.join(', ')}`
      )
    );
    expect(
      found,
      'let the server write that table, or say in trustedWith what decides the value'
    ).toEqual([]);
  });
});

describe('the reading itself', () => {
  it('sees each way a table is opened', () => {
    expect(
      opened(`CREATE POLICY own ON public.a FOR INSERT TO authenticated WITH CHECK (auth.uid()=user_id);
        CREATE POLICY "my own" ON public.b USING (auth.uid()=user_id);
        GRANT SELECT, UPDATE ON public.c, public.d TO authenticated;
        CREATE TABLE public.e (id uuid);`).sort()
    ).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('is quiet about reads, refusals, the server and closed tables', () => {
    expect(
      opened(`CREATE POLICY r ON public.a FOR SELECT TO authenticated USING (true);
        CREATE POLICY s ON public.a TO service_role USING (true) WITH CHECK (true);
        CREATE POLICY n ON public.a FOR INSERT TO authenticated WITH CHECK (false);
        GRANT SELECT ON public.a TO authenticated; GRANT ALL ON public.a TO service_role;
        CREATE TABLE public.b (id uuid); ALTER TABLE public.b ENABLE ROW LEVEL SECURITY;
        CREATE TABLE smarter_private.c (id uuid);`)
    ).toEqual([]);
  });

  it('sees a payment decided from a player-written table', () => {
    const pays = `CREATE FUNCTION public.fn_reward(u uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
      IF (SELECT current_streak FROM public.user_streaks WHERE user_id=u) >= 7 THEN
        PERFORM public.add_diamonds_to_balance(u, 100, 'x', 'y', 'z'); END IF; END $$;`;
    expect(paidFrom(pays, REGISTER.browserWritable)).toEqual([
      { name: 'fn_reward', reads: ['user_streaks'] },
    ]);
    expect(
      paidFrom(pays.replace('user_streaks', 'trivia_streaks'), REGISTER.browserWritable)
    ).toEqual([]);
  });
});
