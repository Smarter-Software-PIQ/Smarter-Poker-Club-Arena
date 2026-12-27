import { describe, expect, it } from 'vitest';
import { migrationNames, migrationFiles } from './helpers/migrationCorpus';

const file = migrationNames().find((name) => name.endsWith('_signature_shop_checkout.sql'));
if (!file) throw new Error('Missing Signature Shop checkout migration');

const versions = migrationFiles(migrationNames().filter((name) => name >= file)).map(
  ({ sql }) => sql
);
const latest = [...versions]
  .reverse()
  .find((sql) => /create\s+(?:or replace\s+)?function\s+public\.fn_signature_shop\s*\(/i.test(sql));
if (!latest) throw new Error('Missing Signature Shop checkout');
const sql = latest
  .replace(/--[^\n]*/g, ' ')
  .replace(/\s+/g, ' ')
  .toLowerCase();

describe('Club Shop Signature checkout', () => {
  it('requires the authenticated service to settle or retrieve a receipt', () => {
    expect(sql).toContain('security invoker');
    expect(sql).toMatch(
      /revoke all on function public\.fn_signature_shop\([^)]*\) from public, anon, authenticated/
    );
    expect(sql).toMatch(
      /grant execute on function public\.fn_signature_shop\([^)]*\) to service_role/
    );
    const ddl = versions[0].toLowerCase();
    expect(ddl).toContain('primary key (account_id,sku)');
    expect(ddl).toContain('enable row level security');
    expect(ddl).toContain('check (lifetime = (diamonds = 0))');
    expect(ddl).toContain(
      'revoke all on table public.signature_shop_orders from public, anon, authenticated, service_role'
    );
  });

  it('prices from the server and keeps only Lifetime carts free', () => {
    expect(sql).toContain(
      "state='lifetime' into strict is_lifetime from public.fn_vip_entitlement(p_account)"
    );
    expect(sql).toContain('case when is_lifetime then 0 else value::integer end');
    expect(sql).toContain('if not (quoted @> p_cart)');
    expect(sql).toContain('if p_request is not null and prior is null then');
    expect(sql).toContain(
      'prior is distinct from p_cart or previous_text is distinct from p_engraving'
    );
  });

  it('serializes retries and grants everything only after a confirmed debit, skipping the ledger for zero', () => {
    const steps = [
      'from public.profiles where id=p_account for no key update',
      'where account_id=p_account and request_id=p_request',
      "'already_owned'",
      'if due > 0 then',
      'public.deduct_diamonds(',
      "debit->>'charged'",
      "debit->>'reference_id'",
      'end if; available := available-due; end if; insert into public.signature_shop_orders',
      'from jsonb_each_text(p_cart)',
    ];
    let cursor = -1;
    for (const step of steps) {
      cursor = sql.indexOf(step, cursor + 1);
      expect(cursor, step).toBeGreaterThan(-1);
    }
    expect(sql.match(/public\.deduct_diamonds\(p_user_id/g)).toHaveLength(1);
    expect(sql).not.toMatch(/update public\.profiles set/);
  });
});
