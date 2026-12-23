/**
 * A FENCED GENERATION MAY READ ITS OWN TIME BANK RECEIPT (2026-10-03)
 *
 * The 16:35Z Postgres restart lost the answer to time-bank debit 6b1de5d5
 * (spin 20a7de08, table 9aa37b13). The receipt had committed, but the engine
 * re-asked under its dead manager's lease and the request hook fenced every
 * re-ask. The flag never cleared, the stopped custody was never written, the
 * manager's stop failed once a minute and stopped_bank_custody_stuck held the
 * restart certificate shut, which blocked the release that fixes the re-ask.
 *
 * 20261003185214 lets exactly one more shape past the fence, a POST to
 * rpc/fn_consume_time_bank under its own marker, and fn_consume_time_bank
 * answers that marker only from an existing receipt. This law pins both
 * halves, the digests, and that nothing else changed.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const FILE = '20261003185214_a_fenced_generation_may_read_its_own_time_bank_receipt.sql';
const SQL = readFileSync(join(MIGRATIONS, FILE), 'utf8');
const D = {
  pre_post: '0c47f87ec4ecfdd5de66308604e92b27',
  pre_def_post: '6027b488b1c77d03642b3d384f275d6a',
  ctb_post: 'b67aabf0a73b754a87f5684de3d68b51',
  ctb_def_post: 'f7b9218b8ee0413fd042f9c8491d5b07',
};
const md5 = (s: string) => createHash('md5').update(s, 'utf8').digest('hex');

function body(tag: string): string {
  const open = SQL.indexOf(`AS ${tag}`) + `AS ${tag}`.length;
  const close = SQL.indexOf(tag, open);
  expect(close).toBeGreaterThan(open);
  return SQL.slice(open, close);
}
const HOOK = body('$fenced_receipt_hook$');
const CONSUME = body('$fenced_receipt_consume$');

function passages(): [string, string][] {
  const check = SQL.slice(SQL.indexOf('DO $fenced_receipt_postimage$'));
  const quoted = [...check.matchAll(/\$r\$([\s\S]*?)\$r\$/g)].map((m) => m[1]);
  expect(quoted.length).toBe(4);
  return [
    [quoted[0], quoted[1]],
    [quoted[2], quoted[3]],
  ];
}

/** What 20261223065216 wrote into fn_consume_time_bank, and what stood there before. */
const ENTITLEMENT_EDITS: Array<[string, string]> = [
  ['  v_meter       record;\n', ''],
  [
    `  PERFORM public.fn_vip_trial_record(p_user_id);
  SELECT * INTO v_meter FROM public.fn_vip_entitlement_meter(p_user_id, 'time_bank_seconds');
  v_is_vip := v_meter.entitled;
  v_is_lifetime := v_meter.unlimited;
  v_month := COALESCE(v_meter.meter_key, v_month);
`,
    `  SELECT
    COALESCE(p.is_vip, false)
      AND (p.vip_tier = 'lifetime' OR p.vip_expires_at IS NULL OR p.vip_expires_at > now()),
    COALESCE(p.is_vip, false) AND p.vip_tier = 'lifetime'
    INTO v_is_vip, v_is_lifetime
    FROM public.profiles p
   WHERE p.id = p_user_id;
`,
  ],
  [
    '    v_used := v_meter.used;\n',
    `    SELECT COALESCE(SUM(usage_count), 0)::int INTO v_used
      FROM public.vip_feature_usage_monthly
     WHERE user_id = p_user_id
       AND feature = 'time_bank_seconds'
       AND month = v_month;
`,
  ],
  ['v_meter.allowance - v_used', '120 - v_used'],
];

describe('a fenced generation may read its own time bank receipt', () => {
  it('installs the stated bodies over the inspected pre-images', () => {
    expect(md5(HOOK)).toBe(D.pre_post);
    expect(md5(CONSUME)).toBe(D.ctb_post);
    for (const digest of [
      '0e6038e3ddf79a4e82f401c41f2a55da',
      '4014592d136fe1dcd1ba5c88492d5c92',
      '6adbdcd86c910c09e56b4f10193d2e55',
      'e8e37336d62cf26b98d310472e0a5f94',
      D.pre_def_post,
      D.ctb_def_post,
    ])
      expect(SQL).toContain(digest);
  });

  it('changes one passage of each body, and restoring them reproduces the pre-images', () => {
    const [[hookNow, hookBefore], [consumeNow, consumeBefore]] = passages();
    expect(HOOK.split(hookNow).length).toBe(2);
    expect(CONSUME.split(consumeNow).length).toBe(2);
    expect(md5(HOOK.replace(hookNow, hookBefore))).toBe('0e6038e3ddf79a4e82f401c41f2a55da');
    expect(md5(CONSUME.replace(consumeNow, consumeBefore))).toBe(
      '6adbdcd86c910c09e56b4f10193d2e55'
    );
  });

  it('admits only a POST to rpc/fn_consume_time_bank, under its own marker, after the lease check failed', () => {
    const fenced = HOOK.slice(HOOK.indexOf('IF NOT FOUND THEN'));
    expect(fenced).toContain(
      "IF v_method = 'POST' AND v_path = 'rpc/fn_consume_time_bank' THEN\n      PERFORM set_config('app.smarter_data_actor', 'fenced-manager-time-bank-receipt', true);"
    );
    expect(HOOK.split("'fenced-manager-time-bank-receipt'").length).toBe(2);
    expect(HOOK).toContain(
      "PERFORM set_config('app.smarter_data_actor', 'tournament-manager', true);"
    );
    expect(HOOK).toContain('FOR KEY SHARE');
  });

  it('answers the marker only from a committed receipt; otherwise it is fenced before any lock or write', () => {
    const replay = CONSUME.indexOf(
      "RETURN v_receipt || jsonb_build_object('idempotent_replay', true);"
    );
    const gate = CONSUME.indexOf(
      "IF current_setting('app.smarter_data_actor', true) = 'fenced-manager-time-bank-receipt' THEN\n    RAISE EXCEPTION 'TOURNAMENT_MANAGER_FENCED"
    );
    const lock = CONSUME.indexOf('PERFORM pg_advisory_xact_lock(');
    expect(replay).toBeGreaterThan(0);
    expect(gate).toBeGreaterThan(replay);
    expect(lock).toBeGreaterThan(gate);
    expect(CONSUME.slice(0, gate)).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
  });

  it('is one transaction with no grant, and the newest definition of both functions', () => {
    expect(SQL.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(SQL.match(/^COMMIT;$/gm)?.length).toBe(1);
    expect(SQL).not.toMatch(/^GRANT /m);
    const laterFiles = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f > FILE);
    const later = laterFiles.filter((f) =>
      readFileSync(join(MIGRATIONS, f), 'utf8').includes(
        'FUNCTION smarter_private.fn_smarter_data_api_pre_request('
      )
    );
    expect(later).toEqual([]);
  });

  /**
   * 2026-12-22: 20261223044912 redefines fn_consume_time_bank so the monthly
   * VIP seconds come from fn_vip_monthly_allowance('time_bank_seconds')
   * instead of the literal 120. That is the one later definition, and the
   * fenced receipt read is this law's to keep: a later body must be the body
   * above with nothing changed but that allowance, so the marker is still
   * answered only from a committed receipt, before any lock or write.
   *
   * 2026-12-23: 20261223065216 asks the one entitlement answer in place of the
   * profiles test, the month's sum and that allowance. ENTITLEMENT_EDITS are
   * the only differences: put back, the body is this law's own again.
   */
  it('a later definition of fn_consume_time_bank keeps this body, changing only the VIP allowance', () => {
    const later = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && f > FILE)
      .filter((f) =>
        readFileSync(join(MIGRATIONS, f), 'utf8').includes('FUNCTION public.fn_consume_time_bank(')
      );
    expect(later).toEqual([
      '20261223044912_vip_monthly_allowances_have_one_server_source.sql',
      '20261223065216_the_first_week_is_free_and_one_function_answers_who_is_vip.sql',
    ]);
    for (const f of later) {
      const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
      const at = sql.indexOf('FUNCTION public.fn_consume_time_bank(');
      const open = sql.indexOf('AS $function$', at) + 'AS $function$'.length;
      const now = sql.slice(open, sql.indexOf('$function$', open));
      if (f.startsWith('20261223065216')) {
        let undone = now;
        for (const [asked, original] of ENTITLEMENT_EDITS) {
          expect(undone.split(asked).length, `${f}: ${asked}`).toBe(2);
          undone = undone.replace(asked, () => original);
        }
        expect(md5(undone), f).toBe(D.ctb_post);
        continue;
      }
      const call = "public.fn_vip_monthly_allowance('time_bank_seconds')";
      expect(now.split(call).length, f).toBe(2);
      expect(md5(now.replace(call, '120')), f).toBe(D.ctb_post);
    }
  });
});
