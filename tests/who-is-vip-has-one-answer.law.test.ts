/**
 * WHO IS VIP HAS ONE ANSWER, AND A SEAT NEVER WAITS FOR IT (2026-12-23).
 *
 * Owner rulings, December 22, 2026: one server answer to "is this player VIP,
 * on the free week or on a pass"; a new player gets the first week free from
 * the first seat, once a person; the week and a pass give features only, never
 * VIP status, chips, Diamonds or a kept cosmetic.
 *
 * HOW IT WAS BEFORE. Nine database functions each decided it from
 * profiles.is_vip in their own words (fn_reveal_rabbit_hunt left Lifetime out,
 * fn_purchase_feature_v2 knew only Lifetime). The one way to lend somebody the
 * table features was to write is_vip, which is what the old free month did,
 * and everything that pays a member followed it.
 *
 * HOW IT IS NOW. public.fn_vip_entitlement(player) decides (20261223065216).
 *
 * THIS LAW FAILS WHEN, in the newest definition of each function:
 *   1. a table feature decides VIP for itself again instead of asking (the
 *      client asks in services/vipEntitlement.ts and nowhere else);
 *   2. the entitlement family writes anything but its own two tables;
 *   3. the week can start before fn_vip_trial_open() turned it on, stops being 168 hours, or the recorder can raise or wait;
 *   4. a later migration records the week from anywhere but the listed
 *      readers. A trigger or a buy-in that called it would put the week in the
 *      path of a seat.
 * docs/changelog/2026-12-23-the-first-week-is-free-and-one-function-answers-who-is-vip.md
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const FROM = '20261223065216';

/** What decides a VIP table feature in the database. Each asks the one answer. */
const READERS = [
  'fn_consume_rabbit_hunt_v2',
  'fn_rabbit_hunt_charge_preview',
  'fn_reveal_rabbit_hunt',
  'fn_use_throwable_v2',
  'fn_consume_time_bank',
  'fn_time_bank_allowance_v2',
  'fn_time_bank_allowance',
  'fn_purchase_feature_v2',
  'sp_theme_asset_is_owned',
];
const FAMILY = [
  'fn_vip_ever_held',
  'fn_vip_trial_identity_keys',
  'fn_vip_trial_first_seat',
  'fn_vip_trial_window',
  'fn_vip_trial_record',
  'fn_vip_entitlement_features',
  'fn_vip_entitlement',
  'fn_vip_entitlement_meter',
  'fn_vip_entitlement_report',
  'fn_my_vip_entitlement',
];
/** Each runs after a seat has committed. None of them takes, moves or ends one. */
const RECORDS_THE_WEEK = [
  'fn_consume_rabbit_hunt_v2',
  'fn_consume_time_bank',
  'fn_reveal_rabbit_hunt',
  'fn_time_bank_allowance_v2',
  'fn_use_throwable_v2',
  'fn_vip_entitlement_report',
];

const strip = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

function definitions(sql: string): Array<{ name: string; text: string }> {
  const code = strip(sql);
  const out: Array<{ name: string; text: string }> = [];
  const re =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:"?[a-z_]+"?\.)?"?([a-z_][a-z0-9_]*)"?\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const rest = code.slice(m.index);
    const open = /\bAS\s+(\$[a-z_]*\$)/i.exec(rest);
    if (!open) continue;
    const end = rest.indexOf(open[1], open.index + open[0].length);
    if (end < 0) continue;
    out.push({ name: m[1].toLowerCase(), text: rest.slice(0, end) });
    re.lastIndex = m.index + end;
  }
  return out;
}

const files = readdirSync(MIGRATIONS)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f) && f.slice(0, 14) >= FROM)
  .sort();
const newest = new Map<string, string>();
const all: Array<{ file: string; name: string; text: string }> = [];
for (const file of files)
  for (const d of definitions(readFileSync(join(MIGRATIONS, file), 'utf8'))) {
    newest.set(d.name, d.text);
    all.push({ file, ...d });
  }

/** The ways these functions have decided VIP for themselves. */
const decidesForItself = (text: string) =>
  /\bvip_expires_at\b|\bvip_tier\b|\bp\.is_vip\b|COALESCE\(\s*(?:p\.)?is_vip|\bsp_is_lifetime_vip\b/i.test(
    text
  );

describe('who is VIP has one answer', () => {
  it('recognises the test each reader used to carry', () => {
    const before = [
      'tests/sql/vip-monthly-allowances/preimage.sql',
      'tests/sql/vip-entitlement/preimage.sql',
    ].flatMap((f) => definitions(readFileSync(join(__dirname, '..', f), 'utf8')));
    expect(before.map((d) => d.name).sort()).toEqual([...READERS].sort());
    for (const d of before) expect(decidesForItself(d.text), d.name).toBe(true);
  });

  it.each(READERS)('%s asks it, and does not decide for itself', (name) => {
    const text = newest.get(name)!;
    expect(text).toMatch(/public\.fn_vip_entitlement(?:_meter)?\(/);
    expect(decidesForItself(text)).toBe(false);
  });

  it('answers lifetime, vip, trial, pass and none, and an expired VIP is not a VIP', () => {
    const text = newest.get('fn_vip_entitlement')!;
    for (const state of ['lifetime', 'vip', 'trial', 'pass', 'none'])
      expect(text).toContain(`'${state}'`);
    expect(text).toMatch(/vip_expires_at IS NULL OR v_profile\.vip_expires_at > p_at/);
  });
});

describe('the client asks it in one place', () => {
  const ROOT = join(__dirname, '..');
  const code = (f: string) =>
    readFileSync(join(ROOT, f), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/^\s*\/\/.*$/gm, '');
  const sources = (readdirSync(join(ROOT, 'src'), { recursive: true }) as string[])
    .map((f) => join('src', f))
    .filter((f) => /\.tsx?$/.test(f) && !/\.(?:test|d)\.tsx?$/.test(f));

  it('only services/vipEntitlement.ts calls the function', () => {
    expect(sources.filter((f) => code(f).includes('fn_my_vip_entitlement'))).toEqual([
      'src/services/vipEntitlement.ts',
    ]);
  });

  it('no table surface reads VIP from the profile row again', () => {
    for (const f of [
      'src/services/VIPService.ts',
      'src/services/ThrowableService.ts',
      'src/hooks/useVIP.tsx',
      'src/components/table/SettingsPanel.tsx',
      'src/components/table/TableMenu.tsx',
      'src/components/table/TableSettingsPanel.tsx',
      'src/components/table/ThemeSettingsModal.tsx',
      'src/components/table/RabbitHunt.tsx',
      'src/pages/TablePage.tsx',
    ])
      expect(code(f), f).not.toMatch(/['"`, ]is_vip\b(?!_only)\s*[,'"`]|vip_expires_at/);
  });

  it('it stays out of the first load: nothing the app shell imports asks it', () => {
    for (const f of [
      'src/App.tsx',
      'src/stores/useUserStore.ts',
      'src/components/navigation/GlobalHeader.tsx',
    ])
      expect(code(f), f).not.toMatch(/vipEntitlement|useVIP'/);
  });
});

describe('the free week gives features and nothing else', () => {
  it.each(FAMILY)('%s writes nothing but the record of the week', (name) => {
    const writes = [
      ...newest
        .get(name)!
        .matchAll(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:public\.)?([a-z_]+)/gi),
    ].map((m) => m[1]);
    expect(writes.sort()).toEqual(
      name === 'fn_vip_trial_record' ? ['vip_trial_identities', 'vip_trials'] : []
    );
  });

  it('lasts 168 hours from the first seat', () => {
    expect(newest.get('fn_vip_trial_window')).toContain("v_first + interval '168 hours'");
  });
});

describe('the free week is off until a migration turns it on', () => {
  const install = strip(readFileSync(join(MIGRATIONS, files[0]), 'utf8'));

  it('installs off, and the switch takes no date and no caller', () => {
    expect(files[0].startsWith(FROM)).toBe(true);
    expect(install).toContain(
      'INSERT INTO public.vip_trial_program (id, opened_at) VALUES (true, NULL);'
    );
    expect(newest.get('fn_vip_trial_open')).toMatch(
      /fn_vip_trial_open\(\)[\s\S]*SET opened_at = COALESCE\(opened_at, now\(\)\)/
    );
    expect(install).toContain(
      'REVOKE ALL ON FUNCTION public.fn_vip_trial_open() FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('no migration sets the date any other way', () => {
    for (const file of files) {
      const code = strip(readFileSync(join(MIGRATIONS, file), 'utf8'));
      const updates = [...code.matchAll(/UPDATE\s+public\.vip_trial_program[^;$]*/gi)];
      expect(updates.length, file).toBe(file === files[0] ? 1 : 0);
    }
  });

  it('only a seat after the switch counts', () => {
    const text = newest.get('fn_vip_trial_first_seat')!;
    expect(text).toContain('s.joined_at > g.opened_at');
    expect(text).toContain('c.opened_at > g.opened_at');
  });
});

describe('a seat never waits for the free week', () => {
  it('the recorder cannot raise and cannot queue', () => {
    const text = newest.get('fn_vip_trial_record')!;
    expect(text).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/);
    expect(text).toContain('pg_try_advisory_xact_lock(');
    expect(text).not.toMatch(/pg_advisory_(?:xact_)?lock\(|FOR (?:NO KEY )?UPDATE/i);
    expect(text).toMatch(/SET lock_timeout TO '250ms'/);
  });

  it('only the listed readers record it, in every migration since', () => {
    const callers = new Set(
      all
        .filter((d) => d.name !== 'fn_vip_trial_record' && /fn_vip_trial_record\(/.test(d.text))
        .map((d) => d.name)
    );
    expect([...callers].sort()).toEqual(RECORDS_THE_WEEK);
  });

  it('no function that touches the trial tables or the recorder is a trigger', () => {
    const triggers = all.filter(
      (d) => /RETURNS\s+trigger/i.test(d.text) && /vip_trial|fn_vip_entitlement/i.test(d.text)
    );
    /* One reader is allowed (2026-12-23): the 26th free note is refused by a trigger on
       player_notes, because the browser writes that table itself. It asks the read-only
       fn_vip_entitlement, never the recorder, and is attached to no other table. */
    const notes = triggers.filter((d) => d.name === 'fn_player_notes_enforce_allowance');
    for (const d of notes) {
      expect(d.text).not.toMatch(/vip_trial|fn_vip_entitlement_report|fn_my_vip_entitlement/i);
      const attached = readFileSync(join(MIGRATIONS, d.file), 'utf8').match(
        /CREATE TRIGGER[^;]*fn_player_notes_enforce_allowance\(\)/g
      );
      expect(attached).toHaveLength(1);
      expect(attached![0]).toMatch(/BEFORE INSERT ON public\.player_notes\b/);
    }
    expect(triggers.filter((d) => !notes.includes(d)).map((d) => `${d.file}: ${d.name}`)).toEqual(
      []
    );
  });
});
