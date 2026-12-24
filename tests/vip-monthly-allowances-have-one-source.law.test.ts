/**
 * A VIP MONTHLY ALLOWANCE IS WRITTEN IN ONE PLACE (2026-12-22).
 *
 * Owner ruling, December 22, 2026: a monthly VIP gets 500 rabbit hunts, 500
 * throwables and 200 time banks a month (200 uses of 20 seconds, 4,000
 * seconds). Lifetime VIP stays unlimited.
 *
 * HOW IT WAS BEFORE. The old figures (100 rabbit hunts, 120 seconds, 500
 * throwables) were each a literal inside the function that metered them:
 * `v_vip_monthly_cap CONSTANT int := 100` in fn_consume_rabbit_hunt_v2,
 * `v_cap CONSTANT int := 100` in fn_rabbit_hunt_charge_preview, `v_free_cap
 * constant integer := 100` in fn_reveal_rabbit_hunt, `120 - v_used` in
 * fn_consume_time_bank, `120 - COALESCE(m.used, 0)` twice in each of
 * fn_time_bank_allowance and fn_time_bank_allowance_v2, `v_free constant
 * integer := 500` in fn_use_throwable_v2, and all of them again in
 * VIPService.ts and in one settings sentence. Twelve copies. Each function
 * was written by a different migration (2026-08-17 to 2026-11-02) that copied
 * the number from the one before it, so there was never a moment when a
 * single edit could change an allowance, and nothing compared the page with
 * the server. That is the shape that had the VIP page printing perks the
 * server did not give (VIPService.ts, 2026-09-05).
 *
 * HOW IT IS NOW. public.fn_vip_monthly_allowances() holds the numbers
 * (migration 20261223044912). Every function that meters one calls
 * public.fn_vip_monthly_allowance('<feature>'), which raises on a feature it
 * does not know. The client's copy is src/constants/vipMonthlyAllowances.ts.
 *
 * THIS LAW FAILS WHEN:
 *   1. the newest database definition and the client copy differ, or either
 *      leaves the owner's ruling;
 *   2. the newest definition of any of the seven metering functions stops
 *      reading the source (through fn_vip_entitlement_meter since 2026-12-23), or any migration after the source's own writes an
 *      allowance as a number again;
 *   3. any client source file other than the one copy writes an allowance as
 *      a number, in an object or in a sentence.
 *
 * To change an allowance: a new migration that redefines
 * fn_vip_monthly_allowances(), the client copy, and RULED below, together.
 * docs/changelog/2026-12-22-vip-monthly-allowances-have-one-server-source.md
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TIME_BANK_SECONDS_PER_USE,
  VIP_MONTHLY_ALLOWANCE_BY_FEATURE,
  VIP_MONTHLY_TIME_BANKS,
  wholeTimeBanks,
} from '../src/constants/vipMonthlyAllowances';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const SOURCE_MIGRATION = '20261223044912_vip_monthly_allowances_have_one_server_source.sql';
const SOURCE_VERSION = SOURCE_MIGRATION.slice(0, 14);
const CLIENT_COPY = 'src/constants/vipMonthlyAllowances.ts';

/** The owner's ruling of December 22, 2026. Emojis and tags are unchanged. */
const RULED = {
  rabbit_hunt: 500,
  time_bank_seconds: 4000,
  throwable: 500,
  emoji_pack: 1200,
  tag_pack: 1000,
} as const;

/** The seven functions that meter an allowance, and the feature each reads. */
const READERS: Record<string, keyof typeof RULED> = {
  fn_consume_rabbit_hunt_v2: 'rabbit_hunt',
  fn_rabbit_hunt_charge_preview: 'rabbit_hunt',
  fn_reveal_rabbit_hunt: 'rabbit_hunt',
  fn_use_throwable_v2: 'throwable',
  fn_consume_time_bank: 'time_bank_seconds',
  fn_time_bank_allowance_v2: 'time_bank_seconds',
  fn_time_bank_allowance: 'time_bank_seconds',
};

const stripSqlComments = (sql: string) =>
  sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

const migrationFiles = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const readMigration = (f: string) => readFileSync(join(MIGRATIONS, f), 'utf8');

/** Every CREATE [OR REPLACE] FUNCTION public.<name> body in a file, comments removed. */
function functionBodies(sql: string): Array<{ name: string; body: string }> {
  const code = stripSqlComments(sql);
  const out: Array<{ name: string; body: string }> = [];
  const re =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const rest = code.slice(m.index);
    const open = /\bAS\s+(\$[a-z_]*\$)/i.exec(rest);
    if (!open) continue;
    const start = open.index + open[0].length;
    const end = rest.indexOf(open[1], start);
    if (end < 0) continue;
    out.push({ name: m[1].toLowerCase(), body: rest.slice(start, end) });
    re.lastIndex = m.index + end;
  }
  return out;
}

/** The newest migration that defines a function, and that body. */
function newestDefinition(name: string): { file: string; body: string } | null {
  for (const file of [...migrationFiles].reverse()) {
    const sql = readMigration(file);
    if (!sql.includes(name)) continue;
    const hit = functionBodies(sql)
      .filter((f) => f.name === name)
      .pop();
    if (hit) return { file, body: hit.body };
  }
  return null;
}

/**
 * The ways an allowance has been written as a number inside a function. Each
 * shape is one that production really held; `preimage.sql` (the seven bodies
 * this law's migration replaced) is the proof that they are recognised.
 */
export function hardCodedAllowances(body: string): string[] {
  const found: string[] = [];
  const shapes: RegExp[] = [
    // v_vip_monthly_cap CONSTANT int := 100;  v_cap ...;  v_free_cap ...;  v_free ...;
    /\bv_(?:vip_[a-z_]*cap|vip_[a-z_]*allowance|free_cap|cap|free|vip_free|allowance)\s+constant\s+int(?:eger)?\s*:=\s*\d+/gi,
    // GREATEST(0, 120 - v_used)   GREATEST(0, 120 - COALESCE(m.used, 0))
    /\b\d{2,}\s*-\s*(?:COALESCE\s*\(\s*)?(?:[a-z_]+\.)?(?:v_)?used\b/gi,
    // v_used < 100
    /\b(?:v_)?used\s*(?:<|>=)\s*\d{2,}\b/gi,
  ];
  for (const re of shapes) for (const m of body.matchAll(re)) found.push(m[0]);
  return found;
}

/** A function is about a VIP allowance when it meters monthly use for a VIP. */
const metersVipUse = (body: string) =>
  /\bis_vip\b/i.test(body) && /\b(?:vip_feature_usage_monthly|throw_usage)\b/i.test(body);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === 'node_modules' || entry === '__tests__') continue;
      walk(path, out);
    } else if (/\.(?:ts|tsx)$/.test(entry) && !/\.(?:test|spec|d)\.tsx?$/.test(entry)) {
      out.push(path);
    }
  }
  return out;
}

const stripJsComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1 ');

/** The ways the client has written an allowance as a number. */
export function hardCodedClientAllowances(src: string): string[] {
  const code = stripJsComments(src);
  const found: string[] = [];
  const shapes: RegExp[] = [
    // rabbitHunts: 100,  timeBankSeconds: 120,  throwables: 500  (not `{ used, limit }` rows,
    // and not a small prize count such as the wheel's `throwables: 8`)
    /\b(?:rabbitHunts|rabbit_hunt|timeBankSeconds|time_bank_seconds|timeBanks|throwables)\s*:\s*\d{3,}\b/g,
    // "100 A Month With VIP"   "100 / Month"   "120s Free Per Month"
    /\b\d{2,}[\d,]*s?\s+(?:A\s+Month\s+With\s+VIP|Free\s+Per\s+Month)\b/g,
    // "100 Free Rabbit Hunts"  "200 Time Banks A Month"  "500 Throwables"
    /\b\d{3,}[\d,]*\s+(?:Free\s+)?(?:Rabbit\s+Hunts?|Time\s+Banks?|Throwables?)\b/g,
  ];
  for (const re of shapes) for (const m of code.matchAll(re)) found.push(m[0]);
  return found;
}

describe('the database source and the client copy say the same thing', () => {
  const source = newestDefinition('fn_vip_monthly_allowances');

  it('finds the source, and it is a single jsonb object of whole numbers', () => {
    expect(source, 'no migration defines fn_vip_monthly_allowances()').not.toBeNull();
    expect(source!.body).toMatch(/^\s*SELECT\s+jsonb_build_object\s*\(/i);
  });

  const pairs = Object.fromEntries(
    [...(source?.body ?? '').matchAll(/'([a-z_]+)'\s*,\s*(\d+)/g)].map((m) => [m[1], Number(m[2])])
  );

  it('the newest database definition holds exactly the ruled numbers', () => {
    expect(pairs).toEqual(RULED);
  });

  it('the client copy holds exactly what the database holds', () => {
    expect({ ...VIP_MONTHLY_ALLOWANCE_BY_FEATURE }).toEqual(pairs);
  });

  it('200 time banks are 4,000 seconds, in whole 20-second banks', () => {
    expect(TIME_BANK_SECONDS_PER_USE).toBe(20);
    expect(VIP_MONTHLY_TIME_BANKS).toBe(200);
    expect(pairs.time_bank_seconds % TIME_BANK_SECONDS_PER_USE).toBe(0);
    expect(wholeTimeBanks(pairs.time_bank_seconds)).toBe(200);
    expect(wholeTimeBanks(39)).toBe(1);
    expect(wholeTimeBanks(-5)).toBe(0);
  });

  it('the accessor refuses a feature it does not know instead of answering nothing', () => {
    const accessor = newestDefinition('fn_vip_monthly_allowance');
    expect(accessor).not.toBeNull();
    expect(accessor!.body).toContain('public.fn_vip_monthly_allowances()');
    expect(accessor!.body).toMatch(/IF\s+v_allowance\s+IS\s+NULL[\s\S]*RAISE\s+EXCEPTION/i);
  });

  it('a visitor cannot call the source; a signed-in player and the engine can', () => {
    const sql = readMigration(source!.file);
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_vip_monthly_allowances\(\), public\.fn_vip_monthly_allowance\(text\)\s+FROM PUBLIC, anon;/
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_vip_monthly_allowances\(\), public\.fn_vip_monthly_allowance\(text\)\s+TO authenticated, service_role;/
    );
  });
});

describe('no database function writes an allowance as a number', () => {
  it('recognises every shape production held before the source existed', () => {
    const before = readFileSync(
      join(ROOT, 'tests/sql/vip-monthly-allowances/preimage.sql'),
      'utf8'
    );
    const bodies = functionBodies(before);
    expect(bodies.map((b) => b.name).sort()).toEqual(Object.keys(READERS).sort());
    for (const { name, body } of bodies) {
      expect(hardCodedAllowances(body), `${name} held a literal`).not.toEqual([]);
      expect(metersVipUse(body), `${name} meters VIP use`).toBe(true);
    }
  });

  it.each(Object.entries(READERS))(
    'the newest %s reads its allowance from the source',
    (name, feature) => {
      const def = newestDefinition(name);
      expect(def, `${name} is not defined by any migration`).not.toBeNull();
      expect(def!.file.slice(0, 14) >= SOURCE_VERSION, `${name} newest in ${def!.file}`).toBe(true);
      // Since 20261223065216 the seven ask fn_vip_entitlement_meter, which reads the source for
      // the player's state (VIP, the free week, a pass); see the next test.
      expect(def!.body).toMatch(
        new RegExp(`public\\.fn_vip_entitlement_meter\\([^;]*'${feature}'`)
      );
      expect(hardCodedAllowances(def!.body), `${name} in ${def!.file}`).toEqual([]);
    }
  );

  it('the entitlement answer takes every allowance from the source', () => {
    const answer = newestDefinition('fn_vip_entitlement');
    expect(answer!.body).toContain('public.fn_vip_monthly_allowances()');
    expect(answer!.body).not.toMatch(/\b(?:125|500|1000|4000)\b/);
    const meter = newestDefinition('fn_vip_entitlement_meter');
    expect(meter!.body).toContain('public.fn_vip_entitlement(p_user_id, p_at)');
    expect(meter!.body).toContain('public.fn_vip_monthly_allowance(p_feature)');
  });

  it('no migration from the source onward meters VIP use against a number of its own', () => {
    const offenders: string[] = [];
    for (const file of migrationFiles.filter((f) => f.slice(0, 14) >= SOURCE_VERSION)) {
      const sql = readMigration(file);
      if (!/is_vip/i.test(sql)) continue;
      for (const { name, body } of functionBodies(sql)) {
        if (!metersVipUse(body)) continue;
        const hits = hardCodedAllowances(body);
        if (hits.length) offenders.push(`${file}: ${name}: ${hits.join(' | ')}`);
      }
    }
    expect(
      offenders,
      'read the allowance with public.fn_vip_monthly_allowance(<feature>) instead'
    ).toEqual([]);
  });

  it('the source migration replaced production text and nothing else in it', () => {
    const before = functionBodies(
      readFileSync(join(ROOT, 'tests/sql/vip-monthly-allowances/preimage.sql'), 'utf8')
    );
    const after = functionBodies(readMigration(SOURCE_MIGRATION));
    for (const { name, body } of before) {
      const now = after.find((f) => f.name === name);
      expect(now, `${name} is redefined`).toBeDefined();
      const call = `public.fn_vip_monthly_allowance('${READERS[name]}')`;
      const restored = now!.body
        .split(call)
        .join(
          READERS[name] === 'time_bank_seconds'
            ? '120'
            : name === 'fn_use_throwable_v2'
              ? '500'
              : '100'
        );
      expect(restored, `${name} differs from production beyond the allowance`).toBe(body);
    }
  });
});

describe('no client file writes an allowance as a number', () => {
  it('recognises the shapes the client held before', () => {
    expect(
      hardCodedClientAllowances('const A = { rabbitHunts: 100, timeBankSeconds: 120 };')
    ).toHaveLength(2);
    expect(
      hardCodedClientAllowances(
        "d = 'Unlimited With Lifetime VIP, 100 A Month With VIP, Then Credits';"
      )
    ).toHaveLength(1);
    expect(hardCodedClientAllowances("t = '500 Free Throwables Every Month';")).toHaveLength(1);
    expect(hardCodedClientAllowances('// VIP members get 100 rabbit hunts a month\n')).toEqual([]);
    expect(
      hardCodedClientAllowances(
        'rabbitHunts: { used: 0, limit: VIP_MONTHLY_ALLOWANCES.rabbitHunts }'
      )
    ).toEqual([]);
  });

  it('only the one copy holds the numbers', () => {
    const offenders: string[] = [];
    for (const path of walk(join(ROOT, 'src'))) {
      const rel = relative(ROOT, path).split('\\').join('/');
      if (rel === CLIENT_COPY) continue;
      const hits = hardCodedClientAllowances(readFileSync(path, 'utf8'));
      if (hits.length) offenders.push(`${rel}: ${hits.join(' | ')}`);
    }
    expect(offenders, `read ${CLIENT_COPY} instead`).toEqual([]);
  });

  it('VIPService builds its list from the one copy', () => {
    const service = stripJsComments(readFileSync(join(ROOT, 'src/services/VIPService.ts'), 'utf8'));
    for (const key of ['rabbit_hunt', 'time_bank_seconds', 'emoji_pack', 'tag_pack', 'throwable'])
      expect(service).toContain(`VIP_MONTHLY_ALLOWANCE_BY_FEATURE.${key}`);
    expect(service).toContain('timeBanks: VIP_MONTHLY_TIME_BANKS');
  });

  it('players are shown time banks, not seconds', () => {
    for (const file of [
      'src/pages/VIPPage.tsx',
      'src/pages/ProfilePage.tsx',
      'src/components/vip/VIPCardsModal.tsx',
    ]) {
      const code = stripJsComments(readFileSync(join(ROOT, file), 'utf8'));
      expect(code, file).toContain('VIP_MONTHLY_ALLOWANCES.timeBanks');
      expect(code, file).not.toContain('VIP_MONTHLY_ALLOWANCES.timeBankSeconds');
    }
  });
});
