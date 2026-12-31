/**
 * LAW - A ROSTER NEVER HIDES A CERTIFICATION ACCOUNT FROM ITSELF
 *
 * The release checks sign in as reserved accounts and read the club roster, its
 * summary, the live seats, a member's record and the upline chain as those
 * accounts. A person never sees one; the account itself must. On 2026-12-30 two
 * migrations put the shared listing rule in those five readers while that rule
 * hid certification accounts from every viewer, and no release was certified
 * until 20261231061603 gave the rule the certification viewer's exception.
 *
 * So each reader hides these accounts in one of two ways only: it asks the
 * shared rule, whose newest definition carries the exception, or it writes the
 * exception beside its own check. The PostgreSQL proof runs all five readers as
 * every kind of viewer, on every migration pull request.
 *
 * Registry: docs/laws.d/a-roster-never-hides-a-certification-account-from-itself.md
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const RESTORED = '20261231061603';
const READERS = [
  'ca_club_roster_rows',
  'ca_club_members_summary',
  'ca_club_live_seats',
  'ca_club_member_detail',
  'ca_club_member_upline_chain',
];
const NAMED = 'public.ca_is_reserved_certification_identity';

const files = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const read = (file: string) => readFileSync(join(MIGRATIONS, file), 'utf8');
const migration = (version: string) => read(files.find((f) => f.startsWith(version))!);
const plain = (text: string) => text.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ');

/** The body of the function a migration creates, or null when it does not. */
const created = (text: string, name: string): string | null => {
  const at = text.search(
    new RegExp(
      `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${name.replace('.', '\\.')}\\s*\\(`,
      'i'
    )
  );
  if (at < 0) return null;
  const tag = /\bAS\s+(\$[A-Za-z0-9_]*\$)/i.exec(text.slice(at));
  return tag ? text.slice(at).split(tag[1])[1] : text.slice(at);
};
const newestRule = (upTo = '99999999999999') =>
  files
    .filter((f) => f.slice(0, 14) <= upTo)
    .reverse()
    .map((f) => created(read(f), 'smarter_private.fn_ca_listed_player'))
    .find((body): body is string => body !== null)!;

/** True when the shared rule shows a certification account to a certification viewer. */
const ruleKeepsTheViewer = (rule: string) =>
  /OR \(auth\.uid\(\) IS NOT NULL AND public\.ca_is_reserved_certification_identity\(auth\.uid\(\)\) AND public\.ca_is_reserved_certification_identity\((?:p\.id|p_id)\)\)/.test(
    plain(rule)
  );

/** The checks in a reader that hide a certification account from itself, under this rule. */
const hidesFromItself = (reader: string, rule: string): string[] => {
  const code = plain(reader)
    // The exception written beside the check, by the viewer flag or in full.
    .replaceAll(`(v_sees_certification OR NOT ${NAMED}(`, '(')
    .replaceAll(`(public.ca_viewer_sees_certification_identities() OR NOT ${NAMED}(`, '(')
    .replaceAll(`${NAMED}(auth.uid()) AND ${NAMED}(`, '(');
  const own =
    code.match(
      /\b(?:fn_ca_reserved_certification_identity|ca_is_reserved_certification_identity|is_system_user)\s*\(|ca-customization-cert|club-create-cert|\.invalid\b/g
    ) ?? [];
  const asks = code.match(/\bfn_ca_listed_player\s*\(|\bca_listed_profiles\b/g) ?? [];
  return [...own, ...(ruleKeepsTheViewer(rule) ? [] : asks)];
};

/** What a migration writes into one reader: its new body, or the edits that patch it. */
const written = (text: string, reader: string): string | null => {
  const body = created(text, `public.${reader}`);
  if (body !== null) return body;
  const code = text.replace(/--[^\n]*/g, '');
  if (!new RegExp(`'(?:public\\.)?${reader}(?:\\(|')`).test(code)) return null;
  if (!/\bEXECUTE\s+(?!ON\b)/i.test(code)) return null;
  // One edit per line names its reader; any other patch is read whole.
  const rows = code.split('\n').filter((line) => line.trim().startsWith(`('${reader}',`));
  return rows.length ? rows.join('\n') : code;
};
const readersHidden = (text: string, rule: string) =>
  READERS.filter((reader) => {
    const part = written(text, reader);
    return part !== null && hidesFromItself(part, rule).length > 0;
  });

const installed: Record<string, string> = JSON.parse(
  readFileSync(
    join(ROOT, 'scripts/ci/fixtures/certification-viewer/production-functions-20261231.json'),
    'utf8'
  )
);
const bodyOf = (reader: string) =>
  Object.entries(installed).find(([name]) => name.startsWith(`public.${reader}(`))![1];
const BROKEN_RULE = installed['smarter_private.fn_ca_listed_player(uuid)'];

describe('A roster never hides a certification account from itself', () => {
  it('refuses all five readers, and both migrations, as they stood on December 30', () => {
    expect(ruleKeepsTheViewer(BROKEN_RULE)).toBe(false);
    expect(ruleKeepsTheViewer(newestRule('20261231061602'))).toBe(false);
    for (const reader of READERS)
      expect(hidesFromItself(bodyOf(reader), BROKEN_RULE), reader).not.toEqual([]);
    expect(readersHidden(migration('20261230174418'), BROKEN_RULE)).toEqual(READERS.slice(0, 4));
    expect(readersHidden(migration('20261230213520'), BROKEN_RULE)).toEqual([
      'ca_club_member_upline_chain',
    ]);
  });

  it('accepts the same readers once the shared rule keeps the certification viewer', () => {
    const rule = newestRule(RESTORED);
    expect(ruleKeepsTheViewer(rule)).toBe(true);
    for (const reader of READERS) expect(hidesFromItself(bodyOf(reader), rule), reader).toEqual([]);
  });

  it('accepts a reader that asks the rule directly, and refuses one with its own check', () => {
    const rule = newestRule(RESTORED);
    const where = (check: string) => `SELECT 1 FROM public.club_members cm WHERE ${check}`;
    for (const check of [
      'smarter_private.fn_ca_listed_player(cm.user_id)',
      'cm.user_id IN (SELECT ls.uid FROM listed ls)',
      `(v_sees_certification OR NOT ${NAMED}(cm.user_id))`,
    ])
      expect(hidesFromItself(where(check), rule), check).toEqual([]);
    for (const check of [
      `NOT ${NAMED}(cm.user_id)`,
      'NOT public.fn_ca_reserved_certification_identity(cm.user_id)',
      'NOT public.is_system_user(au.email)',
      "au.email NOT LIKE 'ca-customization-cert-%'",
      "au.email NOT LIKE '%@example.invalid'",
    ])
      expect(hidesFromItself(where(check), rule), check).toHaveLength(1);
  });

  it('the newest rule keeps the exception, and no later migration hides them in a reader', () => {
    const rule = newestRule();
    expect(
      ruleKeepsTheViewer(rule),
      'the newest smarter_private.fn_ca_listed_player hides a certification account from itself'
    ).toBe(true);
    for (const file of files.filter((f) => f.slice(0, 14) > RESTORED))
      expect(
        readersHidden(read(file), rule),
        `${file} hides a certification account from itself: ask smarter_private.fn_ca_listed_player, or write "(v_sees_certification OR NOT ${NAMED}(<row>))"`
      ).toEqual([]);
  });

  it('the PostgreSQL proof runs on every migration pull request', () => {
    const workflow = readFileSync(
      join(ROOT, '.github/workflows/migration-pg17-proofs.yml'),
      'utf8'
    );
    expect(workflow).toContain(
      'run: python3 -B scripts/ci/test-a-certification-viewer-reads-its-own-roster.py'
    );
  });
});
