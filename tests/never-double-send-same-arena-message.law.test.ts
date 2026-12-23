import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION_PATH = resolve(
  process.cwd(),
  'supabase/migrations/20261223212636_never_double_send_same_arena_message.sql'
);

describe('Law: arena onboarding messages never double-send the same message body in a conversation', () => {
  const sql = readFileSync(MIGRATION_PATH, 'utf8');

  it('pins pre-image and post-image of smarter_private.deliver_arena_message', () => {
    expect(sql).toContain(
      "('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', '3a2155d79a08ca2d9d585e5a2e18f37b')"
    );
    expect(sql).toContain(
      "('smarter_private.deliver_arena_message(public.arena_onboarding_deliveries)', 'c69f383b1f829faeb39e0ac622755017')"
    );
  });

  it('skips delivery with already_sent_same_message when the same sender already sent identical content in the thread', () => {
    expect(sql).toContain('NEVER_DOUBLE_SEND_SAME_MESSAGE_20261223');
    expect(sql).toContain("btrim(coalesce(m.content,''))=btrim(coalesce(body,''))");
    expect(sql).toContain("refusal:='already_sent_same_message'");
    expect(sql).toContain("outcome:='skipped'");
  });

  it('preserves least-privilege ACLs and acquires zero table locks', () => {
    expect(sql).toContain('ACL drifted on deliver_arena_message');
    expect(sql).not.toMatch(/CREATE\s+TRIGGER/i);
    expect(sql).not.toMatch(/ALTER\s+TABLE/i);
  });
});
