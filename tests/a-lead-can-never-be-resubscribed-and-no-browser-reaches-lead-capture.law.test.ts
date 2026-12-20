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
 *
 * Hardened by migration 20261218135730 after a rolled-back production test
 * found two ways round rule 2 that lived outside the lead functions:
 *  6. public.newsletter_subscribers stores every address lowercased and
 *     trimmed (BEFORE trigger + validated CHECK). UNIQUE (email) is
 *     case-sensitive, so an opt-out stored as 'Name@X.com' did not stop a lead
 *     'name@x.com' from being added again, and a STOP missed a capitalised row.
 *  7. A lead STOP writes source = 'unsubscribe', the record the rest of the
 *     site (keep links, engagement stamps, the subscribe API) recognises as an
 *     explicit opt-out. With source left as 'facebook_lead_ad', a stale "keep me
 *     subscribed" link re-activated the person.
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
const HARDENING = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261218135730_newsletter_emails_lowercase_and_lead_stop_unsubscribes.sql'
  ),
  'utf8'
);
const hardening = HARDENING.split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');
const EDGE = readFileSync(resolve(ROOT, 'supabase/functions/lead-capture/index.ts'), 'utf8');
const EXTENSION = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261219204052_lead_capture_crm_sync_conversion_status_bounce_and_followups.sql'
  ),
  'utf8'
);
const extension = EXTENSION.split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');
const code = MIGRATION.split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

function fnBody(name: string, src = code): string {
  const start = src.indexOf(`create or replace function smarter_private.${name}(`);
  expect(start, `${name} is declared`).toBeGreaterThan(-1);
  const end = src.indexOf('end $$;', start);
  return src.slice(start, end);
}

const CALLABLE = ['fn_lead_capture_upsert', 'fn_lead_capture_unsubscribe', 'fn_lead_capture_stats'];
const ALL_EDGE_CALLABLE = [
  ...CALLABLE,
  'fn_lead_capture_welcome_claim',
  'fn_lead_capture_bounce',
  'fn_lead_capture_day_status',
  'fn_lead_capture_followup_due',
  'fn_lead_capture_followup_mark',
  'fn_lead_capture_record_reply',
];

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

  it('the Edge Function reads only the database URL and calls only the lead-capture functions', () => {
    const envReads = [...EDGE.matchAll(/Deno\.env\.get\('([A-Z_]+)'\)/g)].map((m) => m[1]);
    expect(envReads).toEqual(['SUPABASE_DB_URL']);
    const called = [...EDGE.matchAll(/select\s+([a-z_.]+)\(/g)].map((m) => m[1]).sort();
    expect(called).toEqual(ALL_EDGE_CALLABLE.map((f) => `smarter_private.${f}`).sort());
    expect(EDGE).not.toMatch(/\b(insert into|update\s+\w+\s+set|delete from)\b/i);
  });

  it('CRM extension functions stay revoked from browsers, check keys first, suppress bounces, and never re-subscribe', () => {
    expect(extension).not.toMatch(
      /grant\s+execute[^;]*to\s+[^;]*(anon|authenticated|public)/i
    );
    const extPrivateFns = [
      'fn_lead_capture_upsert',
      'fn_lead_capture_welcome_claim',
      'fn_lead_capture_bounce',
      'fn_lead_capture_day_status',
      'fn_lead_capture_followup_due',
      'fn_lead_capture_followup_mark',
      'fn_lead_capture_record_reply',
    ];
    for (const fn of extPrivateFns) {
      const body = fnBody(fn, extension);
      const begin = body.indexOf('begin');
      const firstBlock = body.slice(begin, body.indexOf('end if;', begin));
      expect(firstBlock, fn).toMatch(
        /^begin\s+if not smarter_private\.fn_lead_capture_key_ok\(p_key\) then/
      );
      expect(extension, `${fn} revoked from browsers`).toMatch(
        new RegExp(`revoke all on function smarter_private\\.${fn}\\([^)]*\\) from public, anon, authenticated;`)
      );
    }
    const extServiceFns = [
      'fn_service_lead_key_ok',
      'fn_service_lead_welcome_claim',
      'fn_admin_leads_list',
      'fn_admin_lead_update',
      'fn_service_lead_pipeline_health',
    ];
    for (const fn of extServiceFns) {
      expect(extension, `${fn} revoked from browsers`).toMatch(
        new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated;`)
      );
      expect(extension, `${fn} granted only to service_role`).toMatch(
        new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role;`)
      );
    }
    const upsertBody = fnBody('fn_lead_capture_upsert', extension);
    expect(upsertBody).toMatch(/insert into public\.meta_lead_ads_intake/);
    expect(upsertBody).not.toMatch(/update\s+public\.newsletter_subscribers/i);
    const bounceBody = fnBody('fn_lead_capture_bounce', extension);
    expect(bounceBody).toMatch(/source = case when source in \('resend_complaint', 'resend_bounce'\)\s+then source else 'resend_bounce' end/);
    expect(bounceBody).toMatch(/is_active = false/);
    expect(bounceBody).not.toMatch(/is_active\s*=\s*true/i);
    expect(extension).not.toMatch(/'sms:/);
  });

  it('the marketing list stores every address lowercased, so an opt-out matches in any case', () => {
    expect(hardening).toMatch(
      /create trigger trg_newsletter_subscribers_a_lowercases_email\s+before insert or update of email on public\.newsletter_subscribers/
    );
    // BEFORE triggers fire in name order: the lowercase one must run before the
    // SMS-suppression guard so that guard sees the normalized 'sms:' prefix.
    expect(
      'trg_newsletter_subscribers_a_lowercases_email' <
        'trg_newsletter_subscribers_blocks_suppressed_sms'
    ).toBe(true);
    expect(hardening).toMatch(/new\.email := lower\(btrim\(new\.email\)\)/);
    expect(hardening).toMatch(
      /add constraint newsletter_subscribers_email_is_lowercase\s+check \(email = lower\(btrim\(email\)\)\)/
    );
    expect(hardening).toMatch(/validate constraint newsletter_subscribers_email_is_lowercase/);
    expect(hardening).toMatch(
      /revoke all on function public\.fn_newsletter_subscribers_lowercases_email\(\) from public, anon, authenticated;/
    );
    expect(hardening).not.toMatch(/drop constraint newsletter_subscribers_email_key/i);
  });

  it('a lead STOP is recorded the way the rest of the site recognises an opt-out', () => {
    const start = hardening.indexOf(
      'create or replace function smarter_private.fn_lead_capture_unsubscribe('
    );
    expect(start).toBeGreaterThan(-1);
    const body = hardening.slice(start, hardening.indexOf('end $$;', start));
    expect(body).toMatch(
      /^[\s\S]*?begin\s+if not smarter_private\.fn_lead_capture_key_ok\(p_key\) then/
    );
    expect(body).toMatch(/is_active = false/);
    expect(body).toMatch(
      /source = case when source in \('unsubscribe', 'resend_complaint', 'resend_bounce'\)\s+then source else 'unsubscribe' end/
    );
    expect(body).not.toMatch(/is_active\s*=\s*true/i);
    expect(hardening).toMatch(
      /revoke all on function smarter_private\.fn_lead_capture_unsubscribe\(text, text\) from public, anon, authenticated;/
    );
    expect(hardening).not.toMatch(/grant\s+execute/i);
  });
});
