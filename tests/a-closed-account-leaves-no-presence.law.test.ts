/**
 * A CLOSED ACCOUNT LEAVES NO PRESENCE (2027-01-01).
 *
 * public.ca_presence_location (where an account last was) and
 * public.ca_presence_location_history (its trail) reference nothing, so no
 * delete cascades into them. Until migration 20270101040658 neither function
 * that closes an account removed their rows: on 2027-01-01 production held 246
 * location rows of closed or vanished release-check accounts, up from 27 seven
 * hours earlier, and the certification path left is_online = true behind.
 *
 * There are three ways an account is closed, in two functions, and each one
 * deletes both rows itself, in the transaction that closes it:
 *   1. public.fn_close_account, a person closing their own account;
 *   2. public.cleanup_reserved_certification_account, retired branch (the
 *      profile is marked deleted), which also clears is_online in the UPDATE
 *      that sets the status;
 *   3. the same function, full removal (the auth user is deleted).
 *
 * This file pins the source, by rebuilding both bodies from the production
 * definitions kept beside it and the anchors the migration carries. The
 * behaviour is executed on PostgreSQL by
 * scripts/ci/test-a-closed-account-leaves-no-presence-postgres.py, a step of
 * migration-pg17-proofs.yml.
 *
 * Nothing here is a sweep (CLAUDE.md 10.12): the fix is the closing
 * statement, and the rows already left behind were settled once, in the same
 * migration. The settlement never writes profiles (an engine table).
 *
 * Registry: docs/laws.d/a-closed-account-leaves-no-presence.md
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const md5 = (text: string) => createHash('md5').update(text).digest('hex');
const MIGRATIONS = resolve(ROOT, 'supabase/migrations');
const VERSION = '20270101040658';
const FILES = readdirSync(MIGRATIONS)
  .filter((name) => name.endsWith('.sql'))
  .sort();
const FILE = FILES.find((name) => name.startsWith(`${VERSION}_`))!;
const SQL = readFileSync(resolve(MIGRATIONS, FILE), 'utf8');
/** The file without its comment lines: a rule in a comment is not a rule. */
const CODE = SQL.replace(/^--.*$/gm, '');

const CLEANUP = 'cleanup_reserved_certification_account';
const CLOSE = 'fn_close_account';
const FIXTURES = 'tests/fixtures/a-closed-account-leaves-no-presence';
const LIVE = {
  [CLEANUP]: read(`${FIXTURES}/cleanup-reserved-certification-account-preimage.sql`),
  [CLOSE]: read(`${FIXTURES}/close-account-preimage.sql`),
};
const LOCATION =
  /DELETE FROM public\.ca_presence_location(?: \w+)? WHERE (?:\w+\.)?user_id = p_user_id;/;
const TRAIL =
  /DELETE FROM public\.ca_presence_location_history(?: \w+)? WHERE (?:\w+\.)?user_id = p_user_id;/;

/** A dollar-quoted constant of the patch block, by its tag. */
function constant(tag: string): string {
  const open = SQL.indexOf(`$${tag}$`);
  const close = SQL.indexOf(`$${tag}$`, open + tag.length + 2);
  expect(open, `the migration carries $${tag}$`).toBeGreaterThan(-1);
  expect(close, `$${tag}$ is closed`).toBeGreaterThan(open);
  return SQL.slice(open + tag.length + 2, close);
}
const once = (text: string, anchor: string) => text.split(anchor).length - 1 === 1;
const header = (name: string) =>
  new RegExp(`^-- @replaces-md5: public\\.${name}\\(uuid\\)=([0-9a-f]{32})$`, 'm').exec(SQL)?.[1];
const proof =
  /^-- @live-proof: md5\(pg_get_functiondef\('public\.cleanup_reserved_certification_account\(uuid\)'::regprocedure\)\) = '([0-9a-f]{32})' AND md5\(pg_get_functiondef\('public\.fn_close_account\(uuid\)'::regprocedure\)\) = '([0-9a-f]{32})'$/m.exec(
    SQL
  );

const retiredOld = constant('a1');
const retiredNew = constant('n1');
const removedAfter = constant('a2');
const removedAdd = constant('n2');
const closeAfter = constant('a3');
const closeAdd = constant('n3');
const NEW = {
  [CLEANUP]: LIVE[CLEANUP].replace(retiredOld, retiredNew).replace(
    removedAfter,
    removedAfter + removedAdd
  ),
  [CLOSE]: LIVE[CLOSE].replace(closeAfter, closeAfter + closeAdd),
};

describe('migration 20270101040658 patches the bodies production held', () => {
  it('names the production bodies it replaces', () => {
    expect(header(CLEANUP)).toBe(md5(LIVE[CLEANUP]));
    expect(header(CLOSE)).toBe(md5(LIVE[CLOSE]));
    expect(CODE).toContain(`IF md5(v_cleanup) <> '${md5(LIVE[CLEANUP])}' THEN`);
    expect(CODE).toContain(`IF md5(v_close) <> '${md5(LIVE[CLOSE])}' THEN`);
  });

  it('finds each anchor exactly once, and refuses to install otherwise', () => {
    expect(once(LIVE[CLEANUP], retiredOld)).toBe(true);
    expect(once(LIVE[CLEANUP], removedAfter)).toBe(true);
    expect(once(LIVE[CLOSE], closeAfter)).toBe(true);
    expect(CODE).toContain('CLOSED_ACCOUNT_PRESENCE_CLEANUP_ANCHOR');
    expect(CODE).toContain('CLOSED_ACCOUNT_PRESENCE_CLOSE_ANCHOR');
  });

  it('lands exactly the bodies it says it lands', () => {
    expect(proof?.[1]).toBe(md5(NEW[CLEANUP]));
    expect(proof?.[2]).toBe(md5(NEW[CLOSE]));
    expect(CODE).toContain(`<> '${md5(NEW[CLEANUP])}' THEN`);
    expect(CODE).toContain(`<> '${md5(NEW[CLOSE])}' THEN`);
  });

  it('changes nothing else in either body', () => {
    const added = (name: string) =>
      NEW[name].split('\n').filter((line) => !LIVE[name].split('\n').includes(line));
    const removed = (name: string) =>
      LIVE[name].split('\n').filter((line) => !NEW[name].split('\n').includes(line));
    expect(removed(CLEANUP)).toEqual([
      "      UPDATE public.profiles SET status = 'deleted', updated_at = now()",
    ]);
    expect(removed(CLOSE)).toEqual([]);
    for (const line of [...added(CLEANUP), ...added(CLOSE)]) {
      expect(
        /^\s*--/.test(line) ||
          /ca_presence_location/.test(line) ||
          line ===
            "      UPDATE public.profiles SET status = 'deleted', is_online = false, updated_at = now()",
        `an added line is a comment, a presence delete or the one UPDATE: ${line}`
      ).toBe(true);
    }
  });
});

describe('every way an account is closed takes its presence with it', () => {
  it('a retired certification identity: both rows, and is_online, in the closing statement', () => {
    const body = NEW[CLEANUP];
    const update = body.indexOf(
      "UPDATE public.profiles SET status = 'deleted', is_online = false, updated_at = now()"
    );
    const branch = body.lastIndexOf(
      'IF public.fn_ca_certification_identity_retired(p_user_id) THEN',
      update
    );
    const answered = body.indexOf("'disposition', 'retained_ledger_actor'", update);
    expect(branch).toBeGreaterThan(-1);
    expect(update).toBeGreaterThan(branch);
    const closing = body.slice(branch, answered);
    expect(closing).toMatch(LOCATION);
    expect(closing).toMatch(TRAIL);
    // One UPDATE of profiles closes it; the status is never set without the flag.
    expect(body.match(/UPDATE public\.profiles SET/g)).toHaveLength(1);
    expect(body).not.toContain("SET status = 'deleted', updated_at = now()");
  });

  it('a removed certification identity: both rows before the account is deleted', () => {
    const body = NEW[CLEANUP];
    const removal = body.indexOf('DELETE FROM auth.users WHERE id = p_user_id;');
    const gate = body.lastIndexOf('Refusing To Remove Non-Certification Identity', removal);
    expect(gate).toBeGreaterThan(-1);
    const removing = body.slice(gate, removal);
    expect(removing).toMatch(LOCATION);
    expect(removing).toMatch(TRAIL);
  });

  it('a person closing their own account: both rows, after every refusal, with the closure', () => {
    const body = NEW[CLOSE];
    const lastRefusal = body.lastIndexOf("'ok', false");
    const closed = body.indexOf("is_online = false, status = 'deleted', updated_at = now()");
    expect(lastRefusal).toBeGreaterThan(-1);
    expect(closed).toBeGreaterThan(lastRefusal);
    const closing = body.slice(lastRefusal, closed);
    expect(closing).toMatch(LOCATION);
    expect(closing).toMatch(TRAIL);
    expect(closing).toContain("jsonb_build_object('ca_presence_location', v_n)");
    expect(closing).toContain("jsonb_build_object('ca_presence_location_history', v_n)");
  });

  it('a later definition of either function keeps the deletes', () => {
    for (const name of FILES.filter((file) => file > FILE)) {
      const sql = readFileSync(resolve(MIGRATIONS, name), 'utf8');
      for (const fn of [CLEANUP, CLOSE]) {
        const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
        if (start > -1) {
          // A whole body: it must carry both deletes itself.
          const end = sql.indexOf('$function$;', start);
          const body = sql.slice(start, end > -1 ? end : undefined);
          expect(body, `${name} redefines ${fn} with the location delete`).toMatch(LOCATION);
          expect(body, `${name} redefines ${fn} with the trail delete`).toMatch(TRAIL);
        } else if (
          sql.includes(`@replaces-md5: public.${fn}(uuid)=`) ||
          sql.includes(`pg_get_functiondef('public.${fn}(uuid)'::regprocedure)`)
        ) {
          // A patch of the installed body: it may not touch the presence
          // statements. One that must moves this law in the same commit.
          expect(
            sql.replace(/^--.*$/gm, ''),
            `${name} patches ${fn} without touching its presence deletes`
          ).not.toContain('ca_presence_location');
        }
      }
    }
  });
});

describe('the rows already left behind are settled once, and only those', () => {
  const start = CODE.indexOf('DO $settle$');
  const settle = CODE.slice(start, CODE.indexOf('END $settle$;', start));

  it('removes rows of a closed account or of an account that is gone, in both tables', () => {
    expect(start).toBeGreaterThan(-1);
    for (const [table, alias] of [
      ['ca_presence_location', 'l'],
      ['ca_presence_location_history', 'h'],
    ]) {
      expect(settle).toContain(
        `DELETE FROM public.${table} ${alias}\n` +
          `   WHERE EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = ${alias}.user_id AND p.status = 'deleted')\n` +
          `      OR (NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = ${alias}.user_id)\n` +
          `          AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = ${alias}.user_id));`
      );
    }
  });

  it('refuses above its ceiling, inside the one transaction', () => {
    expect(settle).toContain('IF v_locations > 2000 OR v_trail > 50000 THEN');
    expect(settle).toContain('CLOSED_ACCOUNT_PRESENCE_SETTLEMENT_TOO_LARGE');
    expect(CODE.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(CODE.match(/^COMMIT;$/gm)).toHaveLength(1);
  });

  it('writes no engine table and schedules nothing', () => {
    // Outside the two patched bodies, which keep their own closing UPDATE.
    const patch = CODE.indexOf('DO $patch$');
    const outside = CODE.slice(0, patch) + CODE.slice(CODE.indexOf('END $patch$;', patch));
    expect(patch).toBeGreaterThan(-1);
    expect(outside).not.toMatch(/\b(UPDATE|INSERT INTO|DELETE FROM)\s+(public\.)?profiles\b/i);
    expect(CODE).not.toMatch(/\b(ALTER|CREATE|DROP)\s+(TABLE|TRIGGER|INDEX)\b/i);
    expect(CODE).not.toMatch(/cron\.|pg_cron/i);
    // Horses are players (CLAUDE.md 10.5): no rule here reads who is a horse.
    expect(SQL).not.toMatch(/is_horse/);
  });
});

describe('the proof stays wired', () => {
  it('runs as a step of migration-pg17-proofs.yml and starts on its own files', () => {
    const workflow = read('.github/workflows/migration-pg17-proofs.yml');
    const script = 'scripts/ci/test-a-closed-account-leaves-no-presence-postgres.py';
    expect(workflow).toContain(`run: python3 -B ${script}`);
    expect(workflow).toContain(`      - ${script}\n`);
    expect(workflow).toContain(`      - ${FIXTURES}/**\n`);
    const text = read(script);
    expect(text).toContain("'20270101040658_a_closed_account_leaves_no_presence.sql'");
    expect(text).toContain('CLOSED_ACCOUNT_PRESENCE_SETTLEMENT_TOO_LARGE');
    expect(text).toContain('CLOSED_ACCOUNT_PRESENCE_CLEANUP_PREIMAGE_MISMATCH');
  });

  it('probes both functions with an id nobody has and unwinds', () => {
    expect(SQL).toContain(`-- @probe-for: public.${CLEANUP}\n`);
    expect(SQL).toContain(`-- @probe-for: public.${CLOSE}\n`);
    expect(CODE).toContain("RAISE EXCEPTION 'probe-unwind';");
  });
});
