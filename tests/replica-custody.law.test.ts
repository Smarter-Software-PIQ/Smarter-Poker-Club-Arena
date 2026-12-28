import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const dir = join(__dirname, '../supabase/migrations');
const migration = '20261227224546_pending_cash_custody_refuses_replica_writes_and_truncation.sql';
const normalized = (file: string) =>
  readFileSync(join(dir, file), 'utf8')
    .replace(/--[^\n]*/g, '')
    .replace(/"/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();

it('makes both pending stores refuse replica DML and TRUNCATE, without changing balances', () => {
  const sql = normalized(migration);
  for (const table of ['cash_rake_pending', 'hand_bank_obligation_pending']) {
    for (const op of ['write', 'truncate']) {
      expect(sql).toContain(
        `alter table public.${table} enable always trigger aaa_ca_refuse_replica_money_${op};`
      );
    }
  }
  expect(sql).not.toMatch(/\b(insert into|update|delete from|truncate table)\b/);
  expect(sql).toContain("tgenabled <> 'a'");
});

it('new replica refusal triggers must run in replica sessions from their first migration', () => {
  for (const file of readdirSync(dir).filter((f) => f > migration && f.endsWith('.sql'))) {
    const sql = normalized(file);
    const guards =
      /create (?:or replace )?trigger (\w+) [^;]*? on (?:public\.)?(\w+) [^;]*?execute (?:function|procedure) (?:public\.)?fn_ca_refuse_replica_money_write\s*\(/g;
    for (const [, name, table] of sql.matchAll(guards)) {
      expect(sql, file).toMatch(
        new RegExp(
          `alter table (?:only )?(?:public\\.)?${table} enable always trigger ${name}\\s*;`
        )
      );
    }
    expect(sql, file).not.toMatch(
      /\b(?:disable|enable(?: replica)?) trigger aaa_ca_refuse_replica_money_(write|truncate)\b/
    );
  }
});
