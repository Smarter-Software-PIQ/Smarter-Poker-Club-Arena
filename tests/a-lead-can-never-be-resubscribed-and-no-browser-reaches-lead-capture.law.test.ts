/**
 * LAW (2026-12-18): THE LEAD-CAPTURE DOOR STAYS SHUT TO BROWSERS, AND NOBODY WHO
 * OPTED OUT IS EVER PUT BACK ON THE MARKETING LIST.
 *
 * Migration 20261218031046 lets the owner's Mac lead watcher add each Facebook
 * lead to public.newsletter_subscribers through three smarter_private functions,
 * reached only by the Edge Function supabase/functions/lead-capture.
 *
 * What this pins, and why each one matters:
 *  1. No browser role can execute any fn_lead_capture_* function. They are
 *     SECURITY DEFINER writers; a browser grant would let anyone with the
 *     public key add or remove people from the email list (rule 5 of
 *     scripts/ci/check-definer-authorization.mjs).
 *  2. The add function inserts with ON CONFLICT (email) DO NOTHING and never
 *     UPDATEs newsletter_subscribers. A later "upsert" that set is_active = true
 *     would silently re-subscribe people who replied STOP: a legal problem
 *     (CAN-SPAM opt-out) and the end of the owner's sender reputation.
 *  3. Every function checks the key before doing anything.
 *  4. The Edge Function reads no secret but SUPABASE_DB_URL and calls nothing
 *     but the three functions.
 *  5. No SMS list row is created: the form asks no consent to text (TCPA).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIGRATION = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261218031046_lead_capture_adds_facebook_leads_to_the_marketing_list.sql'
  ),
  'utf8'
);
const EDGE = readFileSync(resolve(ROOT, 'supabase/functions/lead-capture/index.ts'), 'utf8');
const code = MIGRATION.split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

function fnBody(name: string): string {
  const start = code.indexOf(`create or replace function smarter_private.${name}(`);
  expect(start, `${name} is declared`).toBeGreaterThan(-1);
  const end = code.indexOf('end $$;', start);
  return code.slice(start, end);
}

const CALLABLE = ['fn_lead_capture_upsert', 'fn_lead_capture_unsubscribe', 'fn_lead_capture_stats'];

describe('lead capture law', () => {
  it('no browser role can execute any lead-capture function', () => {
    expect(code).not.toMatch(
      /grant\s+execute[^;]*fn_lead_capture[^;]*to\s+[^;]*(anon|authenticated|public)/i
    );
    for (const fn of [...CALLABLE, 'fn_lead_capture_key_ok', 'fn_lead_capture_norm_email']) {
      expect(code, `${fn} revoked from browsers`).toMatch(
        new RegExp(
          `revoke all on function smarter_private\\.${fn}\\([^)]*\\) from public, anon, authenticated;`
        )
      );
    }
    expect(code).not.toMatch(/function\s+public\.fn_lead_capture/i);
  });

  it('browsers cannot read the contact or key tables', () => {
    // anon and authenticated hold USAGE on smarter_private in production (measured
    // 2026-12-18), so these table revokes are what keep names, emails and phones
    // and the key fingerprints out of a browser's reach.
    for (const table of ['lead_contacts', 'lead_capture_keys']) {
      expect(code, table).toMatch(
        new RegExp(`revoke all on smarter_private\\.${table} from public, anon, authenticated;`)
      );
      expect(code, table).toMatch(
        new RegExp(`alter table smarter_private\\.${table} enable row level security;`)
      );
      expect(code, table).not.toMatch(
        new RegExp(`grant [^;]* on (table )?smarter_private\\.${table} to`, 'i')
      );
    }
  });

  it('the add function never re-subscribes anyone', () => {
    const body = fnBody('fn_lead_capture_upsert');
    expect(body).toMatch(
      /insert into public\.newsletter_subscribers[\s\S]*on conflict \(email\) do nothing/
    );
    expect(body).not.toMatch(/update\s+public\.newsletter_subscribers/i);
    expect(body).not.toMatch(/is_active\s*=\s*true/i);
  });

  it('every callable function checks the key first', () => {
    for (const fn of CALLABLE) {
      const body = fnBody(fn);
      // The first statement after BEGIN, bounded by the end of its IF block.
      const begin = body.indexOf('begin');
      const firstBlock = body.slice(begin, body.indexOf('end if;', begin));
      expect(firstBlock, fn).toMatch(
        /^begin\s+if not smarter_private\.fn_lead_capture_key_ok\(p_key\) then/
      );
    }
  });

  it('the stored key is only ever a fingerprint', () => {
    expect(code).toMatch(/key_hash\s+text primary key check \(key_hash ~ '\^\[0-9a-f\]\{64\}\$'\)/);
    expect(code).toMatch(/sha256\(convert_to\(p_key, 'UTF8'\)\)/);
  });

  it('creates no SMS list row and assumes no consent to text', () => {
    expect(code).not.toMatch(/'sms:/);
    expect(code).toMatch(/sms_marketing_consent boolean not null default false/);
  });

  it('the Edge Function reads only the database URL and calls only the three functions', () => {
    const envReads = [...EDGE.matchAll(/Deno\.env\.get\('([A-Z_]+)'\)/g)].map((m) => m[1]);
    expect(envReads).toEqual(['SUPABASE_DB_URL']);
    const called = [...EDGE.matchAll(/select\s+([a-z_.]+)\(/g)].map((m) => m[1]).sort();
    expect(called).toEqual(CALLABLE.map((f) => `smarter_private.${f}`).sort());
    expect(EDGE).not.toMatch(/\b(insert into|update\s+\w+\s+set|delete from)\b/i);
  });
});
