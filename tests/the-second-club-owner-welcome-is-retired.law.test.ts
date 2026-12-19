/**
 * THE SECOND AUTO-SEND CLUB OWNER WELCOME IS RETIRED (2026-12-19)
 *
 * Owner instruction: remove the second 10-minute auto-send Messenger welcome
 * ("If you have any issues or if you need anything or have any suggestions,
 * feel free to message me here...") so only the first immediate downline
 * welcome message is ever sent inside Messenger.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const files = readdirSync(MIGRATIONS_DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();

function latestFunction(name: string): { file: string; body: string } {
  const header = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\(`, 'i');
  for (const file of [...files].reverse()) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    const start = sql.search(header);
    if (start < 0) continue;
    const rest = sql.slice(start);
    const end = rest.search(/\$function\$\s*;/);
    return { file, body: rest.slice(0, end > 0 ? end : rest.length) };
  }
  throw new Error(`no migration defines public.${name}`);
}

const stripComments = (sql: string) => sql.replace(/--[^\n]*/g, '');

describe('the second auto-send club owner welcome is retired', () => {
  it('fn_deliver_club_messenger_welcome never queues club_messenger_owner_followups and keeps the first downline welcome', () => {
    const { body } = latestFunction('fn_deliver_club_messenger_welcome');
    const code = stripComments(body);
    expect(code).not.toContain('club_messenger_owner_followups');
    expect(code).not.toContain('club_messenger_owner_welcome_templates');
    expect(code).toContain('fn_send_club_welcome_text');
    expect(code).toContain("'downline'");
    expect(code).toContain('fn_ca_is_cert_account(NEW.user_id)');
    expect(code).not.toMatch(/is_horse/i);
  });

  it('fn_dispatch_club_owner_welcomes never sends messages and cancels any pending followups', () => {
    const { body } = latestFunction('fn_dispatch_club_owner_welcomes');
    const code = stripComments(body);
    expect(code).not.toContain('fn_send_club_welcome_text');
    expect(code).toContain("'cancelled'");
    expect(code).toContain("'sent', 0");
  });

  it('fn_save_club_owner_welcome_message refuses saving or enabling a second welcome', () => {
    const { body } = latestFunction('fn_save_club_owner_welcome_message');
    const code = stripComments(body);
    expect(code).not.toContain('INSERT INTO public.club_messenger_owner_welcome_templates');
    expect(code).toContain('The Second Club Owner Welcome Message Has Been Retired');
    expect(code).toContain("ERRCODE = '42501'");
  });

  it('ClubWelcomeMessagePage removes the second Club Welcome (10 Minutes) option from UI', () => {
    const page = readFileSync(join(ROOT, 'src', 'pages', 'ClubWelcomeMessagePage.tsx'), 'utf8');
    expect(page).not.toContain('club_owner');
    expect(page).not.toContain('Club Welcome (10 Minutes)');
    expect(page).not.toContain('Message Purpose');
    expect(page).toContain('holdUnsavedWork()');
  });
});
