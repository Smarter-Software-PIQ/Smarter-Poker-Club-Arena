import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW: VIP & PROMO CRITICAL FINANCIAL ALERTS NEVER FIRE ON TRANSIENT
 *       CONCURRENCY SQLSTATES, VIP SETTLEMENT LOCKS PROFILES FIRST, AND
 *       RESOLVED-TWIN TRIGGER CLOSES RESOLVES_EVENT_IDS TWINS (2026-12-21)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Class hardening for the Dec 21, 2026 07:56 AM Chicago Money-Integrity
 * Daily Summary incidents:
 *   - vip_signup_promo_diamonds (financial_alerts 3a848879-6821-40f0-a70d-f69636201d08)
 *   - vip_signup_promo_chips    (financial_alerts a45adff9-2bbe-4144-90b9-da4c9b663824)
 *   - StripeVipPaymentUnconfirmed (operational_alert_events 461931)
 *
 * Why this database is guarded from BOTH repositories:
 *   World Hub and Club Arena share one Supabase PostgreSQL database
 *   (kuklfnapbkmacvwxktbh). Without a symmetric required-CI law in Club Arena,
 *   a future Club Arena migration touching fn_ca_signup_bonus,
 *   fn_sp_grant_promo_signup_chips, fn_sp_vip_*, vip_signup_promo_note_chips,
 *   or b_operational_alert_resolved_twin_closes_firing could silently
 *   reintroduce:
 *     1. AB-BA row-lock inversion between public.vip_subscriptions and public.profiles;
 *     2. EXCEPTION WHEN OTHERS subtransactions that swallow transient concurrency
 *        SQLSTATEs (40P01 deadlock_detected, 40001 serialization_failure,
 *        55P03 lock_not_available, 57014 query_canceled) into false critical
 *        financial_alerts rows;
 *     3. A WHEN filter on b_operational_alert_resolved_twin_closes_firing that
 *        drops World Hub resolves_event_ids / :resolved twins; or
 *     4. Missing cross-repo alert-producer resolution contracts for worldhub.*
 *        operational alert sources.
 */
const ROOT = join(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const SIBLING_MIGRATIONS_DIR = join(ROOT, 'docs', 'reliability-controller', 'sibling-migrations');
const REGISTRY_PATH = join(
  ROOT,
  'docs',
  'reliability-controller',
  'alert-producer-resolution.json'
);
const LAW_CUTOFF = '20261221000000';
const ESTATE_MONEY_SUBXACT_CUTOFF = '20261221203010';
const PHASE3_LOCK_ORDER_CUTOFF = '20261222140000';

const VIP_PROFILE_FIRST_FUNCTIONS = new Set([
  'public.fn_sp_settle_vip_paid_invoice',
  'public.fn_sp_vip_signup_promo_award',
  'public.fn_sp_vip_renewal_promo_award',
  'public.fn_sp_vip_signup_promo_claim_chips',
  'public.fn_sp_vip_promo_payment_reversed',
  'public.fn_claim_kings_club_ad_offer',
  'public.fn_claim_club_invite_chip_offers',
  'public.settle_diamond_card_purchase_atomic',
  'public.fn_diamond_purchase_refund',
  'public.redeem_vip_gift_atomic',
  'public.settle_vip_lifetime_card_purchase_atomic',
  'public.reconcile_vip_lifetime_card_reversal_atomic',
]);

const PHASE3_PROFILE_FIRST_FUNCTIONS = new Set([
  'public.fn_ca_signup_bonus',
  'public.fn_ca_bankroll_challenge_pay_bonus',
  'public.fn_iap_settle_event',
  'public.fn_diamond_purchase_dispute',
  'public.reverse_vip_gift_atomic',
  'public.return_vip_gift_atomic',
  'public.fn_growth_apply_play_grant',
]);

const PROMO_DISBURSE_FUNCTIONS = new Set([
  'public.fn_ca_signup_bonus',
  'public.fn_sp_grant_promo_signup_chips',
  'public.fn_sp_vip_renewal_promo_award',
  'public.fn_claim_kings_club_ad_offer',
  'public.fn_claim_club_invite_chip_offers',
  'public.settle_diamond_card_purchase_atomic',
  'public.fn_diamond_purchase_refund',
  'public.fn_iap_settle_event',
]);

const PHASE3_SUBXACT_FUNCTIONS = new Set([
  'public.fn_sp_vip_signup_promo_claim_chips',
  'public.fn_ca_bankroll_challenge_pay_bonus',
  'public.fn_diamond_purchase_dispute',
  'public.fn_ca_consume_purchase_lots',
  'public.fn_ca_diamond_incident',
  'public.fn_award_daily_mission_milestones',
  'public.fn_ca_commerce_execute_approved_refunds',
  'public.fn_growth_apply_play_grant',
  'public.fn_sp_announcement_award_run',
]);

const MONEY_LEDGER_BODY_MARKER =
  /\b(?:chip_ledger|diamond_transactions|diamond_purchases|diamond_purchase_lots|vip_subscriptions|vip_signup_promo_awards|vip_renewal_promo_awards|fn_promo_disburse|fn_ca_mint|award_diamonds_v2|add_diamonds_to_balance)\b/i;

const REQUIRED_TRANSIENT_SQLSTATES = ['40P01', '40001', '55P03', '57014'] as const;

export function stripSqlComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, '');
}

export function extractFunctionBodies(sql: string): Array<{ name: string; body: string }> {
  const clean = stripSqlComments(sql);
  const out: Array<{ name: string; body: string }> = [];
  const re =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+((?:public|smarter_private)\.[a-z0-9_]+)\s*\([^)]*\)[\s\S]*?AS\s+(\$[a-zA-Z0-9_]*\$)([\s\S]*?)\2/gi;
  for (const m of clean.matchAll(re)) {
    out.push({ name: m[1].toLowerCase(), body: m[3] });
  }
  return out;
}

export function functionSwallowsTransientIntoCriticalAlertOrDisburseFailure(
  fnName: string,
  body: string,
  {
    includeEstateMoneyMutators = true,
    includePhase3Functions = true,
  }: { includeEstateMoneyMutators?: boolean; includePhase3Functions?: boolean } = {}
): boolean {
  const catchesWhenOthers = /EXCEPTION\s+WHEN\s+OTHERS\s+THEN/i.test(body);
  if (!catchesWhenOthers) return false;
  const writesCriticalFinancialAlert =
    /INSERT\s+INTO\s+public\.financial_alerts\b/i.test(body) && /'critical'/i.test(body);
  const normalized = fnName.toLowerCase();
  const isPromoDisburseProducer =
    PROMO_DISBURSE_FUNCTIONS.has(normalized) ||
    (includePhase3Functions && PHASE3_SUBXACT_FUNCTIONS.has(normalized));
  const isMoneyLedgerMutator = includeEstateMoneyMutators && MONEY_LEDGER_BODY_MARKER.test(body);
  if (!writesCriticalFinancialAlert && !isPromoDisburseProducer && !isMoneyLedgerMutator) {
    return false;
  }
  const parts = body.split(/\bEXCEPTION\b/i);
  for (let i = 1; i < parts.length; i++) {
    const rawBlock = parts[i];
    const prevSegment = parts[i - 1];
    const tryBody = prevSegment.split(/\bBEGIN\b/i).at(-1) ?? prevSegment;
    const handler = rawBlock.split(/\bEND\s*;/i)[0];
    if (!/\bWHEN\s+OTHERS\s+THEN\b/i.test(handler)) continue;
    const whenOthersBody = handler.split(/\bWHEN\s+OTHERS\s+THEN\b/i)[1];
    if (
      /^\s*(?:PERFORM\s+(?:pg_catalog\.)?set_config\([^;]+;\s*)*RAISE\s*;\s*$/i.test(whenOthersBody)
    )
      continue;
    // Best-effort UI notification subtransactions (`PERFORM public.fn_raise_notification(...)`)
    // that do not touch money/ledger objects or file critical financial_alerts are non-financial.
    const isBestEffortNotificationBlock =
      /\bfn_raise_notification\b/i.test(tryBody) &&
      !MONEY_LEDGER_BODY_MARKER.test(tryBody) &&
      !/INSERT\s+INTO\s+public\.financial_alerts\b/i.test(`${tryBody}\n${whenOthersBody}`);
    if (isBestEffortNotificationBlock) continue;
    if (!REQUIRED_TRANSIENT_SQLSTATES.every((code) => whenOthersBody.includes(`'${code}'`))) {
      return true;
    }
  }
  return false;
}

export function vipFunctionViolatesProfileFirstLockOrder(
  fnName: string,
  body: string,
  { includePhase3 = false }: { includePhase3?: boolean } = {}
): boolean {
  const normalized = fnName.toLowerCase();
  const isPhase1Or2 = VIP_PROFILE_FIRST_FUNCTIONS.has(normalized);
  const isPhase3 = includePhase3 && PHASE3_PROFILE_FIRST_FUNCTIONS.has(normalized);
  if (!isPhase1Or2 && !isPhase3) return false;
  // Strip DECLARE section (%ROWTYPE variable declarations) before checking executable lock order.
  const execBody = body.replace(/^[\s\S]*?\bBEGIN\b/i, '');
  const profileLockIdx = execBody.search(
    /FROM\s+public\.profiles\b[\s\S]{0,140}?FOR\s+(?:NO\s+KEY\s+)?UPDATE/i
  );
  if (profileLockIdx === -1) return true;
  const advisoryIdx = execBody.indexOf('vip-paid-invoice:');
  if (advisoryIdx !== -1 && advisoryIdx < profileLockIdx) return true;
  if (normalized !== 'public.fn_sp_vip_promo_payment_reversed') {
    for (const target of [
      'public.vip_subscriptions',
      'public.vip_signup_promo_awards',
      'public.vip_renewal_promo_awards',
      'fn_club_membership_lock',
    ]) {
      const idx = execBody.indexOf(target);
      if (idx !== -1 && idx < profileLockIdx) return true;
    }
    for (const childRowLockRe of [
      /FROM\s+public\.ca_bankroll_challenge_entries\b[\s\S]{0,160}?\bFOR\s+(?:NO\s+KEY\s+)?UPDATE/i,
      /FROM\s+public\.diamond_purchases\b[\s\S]{0,120}?\bFOR\s+(?:NO\s+KEY\s+)?UPDATE/i,
      /FROM\s+public\.vip_gifts\b[\s\S]{0,120}?\bFOR\s+(?:NO\s+KEY\s+)?UPDATE/i,
      /FROM\s+public\.growth_play_chip_grants\b[\s\S]{0,120}?\bFOR\s+(?:NO\s+KEY\s+)?UPDATE/i,
    ]) {
      const idx = execBody.search(childRowLockRe);
      if (idx !== -1 && idx < profileLockIdx) return true;
    }
  }
  return false;
}

export function resolvedTwinTriggerDropsResolvesEventIds(sql: string): boolean {
  const clean = stripSqlComments(sql);
  const m = clean.match(
    /CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+b_operational_alert_resolved_twin_closes_firing\b([\s\S]*?)EXECUTE\s+FUNCTION/i
  );
  if (!m) return false;
  const header = m[1];
  return !(header.includes('resolves_event_ids') && header.includes(':resolved'));
}

describe('VIP money-integrity transient SQLSTATE, lock-order, and resolved-twin hardening', () => {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f))
    .sort();

  it('registers every World Hub operational alert producer (including worldhub.stripe-webhook) in alert-producer-resolution.json', () => {
    const registry = JSON.parse(readFileSync(REGISTRY_PATH, 'utf8')).sources as Record<
      string,
      { kind: string; via?: string; resolvers?: string[]; reason?: string }
    >;
    const requiredWorldHubTwinProducers = [
      'worldhub.cron-health',
      'worldhub.deploy-monitor',
      'worldhub.hetzner-silence',
      'worldhub.push-health',
      'worldhub.revenuecat-webhook',
      'worldhub.scheduled-job-watch',
      'worldhub.stripe-webhook',
      'worldhub.text-channel',
      'worldhub.trivia-money-watch',
      'worldhub.trivia-questions',
    ];
    for (const src of requiredWorldHubTwinProducers) {
      expect(
        registry[src],
        `${src} must be registered in alert-producer-resolution.json`
      ).toBeDefined();
      expect(registry[src].kind, `${src} must resolve via twin-event`).toBe('twin-event');
      expect(Boolean(registry[src].via), `${src} must declare its resolver via`).toBe(true);
    }
    expect(registry['worldhub.stripe-webhook'].via).toContain('vip_resolve_paid_invoice_alert');
    expect(registry['worldhub.stripe-webhook'].via).toContain('resolve_paid_stripe_checkout_alert');
    expect(registry['worldhub.revenuecat-webhook'].via).toContain('resolveIapSettlementAlerts');
    expect(registry['worldhub.revenuecat-webhook'].via).toContain('fn_iap_settle_event');
  });

  it('FAIL-BEFORE proof: catches the exact pre-fix transient-swallowing, lock-order, and trigger-filter defects', () => {
    const preFixRenewalSql = readFileSync(
      join(MIGRATIONS_DIR, '20261218143127_beating_a_horse_never_costs_a_paid_vip_reward.sql'),
      'utf8'
    );
    const preFixRenewalBodies = extractFunctionBodies(preFixRenewalSql);
    const preFixRenewal = preFixRenewalBodies.find(
      (f) => f.name === 'public.fn_sp_vip_renewal_promo_award'
    );
    expect(preFixRenewal).toBeDefined();
    expect(
      functionSwallowsTransientIntoCriticalAlertOrDisburseFailure(
        preFixRenewal!.name,
        preFixRenewal!.body
      )
    ).toBe(true);
    expect(vipFunctionViolatesProfileFirstLockOrder(preFixRenewal!.name, preFixRenewal!.body)).toBe(
      true
    );

    const preFixBonusSql = readFileSync(
      join(MIGRATIONS_DIR, '20261218024339_a_paid_vip_signup_always_pays_its_25_promo_chips.sql'),
      'utf8'
    );
    const preFixBonus = extractFunctionBodies(preFixBonusSql).find(
      (f) => f.name === 'public.fn_ca_signup_bonus'
    );
    expect(preFixBonus).toBeDefined();
    expect(
      functionSwallowsTransientIntoCriticalAlertOrDisburseFailure(
        preFixBonus!.name,
        preFixBonus!.body
      )
    ).toBe(true);

    const preFixTriggerSql = readFileSync(
      join(
        MIGRATIONS_DIR,
        '20261031191120_mirror_alert_receipts_and_resolved_twins_are_informational.sql'
      ),
      'utf8'
    );
    expect(resolvedTwinTriggerDropsResolvesEventIds(preFixTriggerSql)).toBe(true);

    const prePhase3ChallengeSql = readFileSync(
      join(MIGRATIONS_DIR, '20261221163822_bankroll_challenge_vip_promo_1500_and_bubbaflex.sql'),
      'utf8'
    );
    const prePhase3Bodies = extractFunctionBodies(prePhase3ChallengeSql);
    const prePhase3Signup = prePhase3Bodies.find((f) => f.name === 'public.fn_ca_signup_bonus');
    const prePhase3PayBonus = prePhase3Bodies.find(
      (f) => f.name === 'public.fn_ca_bankroll_challenge_pay_bonus'
    );
    expect(prePhase3Signup).toBeDefined();
    expect(prePhase3PayBonus).toBeDefined();
    expect(
      vipFunctionViolatesProfileFirstLockOrder(prePhase3Signup!.name, prePhase3Signup!.body, {
        includePhase3: true,
      })
    ).toBe(true);
    expect(
      vipFunctionViolatesProfileFirstLockOrder(prePhase3PayBonus!.name, prePhase3PayBonus!.body, {
        includePhase3: true,
      })
    ).toBe(true);
    expect(
      functionSwallowsTransientIntoCriticalAlertOrDisburseFailure(
        prePhase3PayBonus!.name,
        prePhase3PayBonus!.body
      )
    ).toBe(true);
  });

  it('PASS-AFTER & forward migration guard: no post-2026-12-21 migration swallows transient SQLSTATEs, inverts VIP profile locks, or drops resolves_event_ids twins', () => {
    const fixedSample = `
      CREATE OR REPLACE FUNCTION public.fn_sp_vip_renewal_promo_award(p_user_id uuid)
      RETURNS jsonb LANGUAGE plpgsql AS $function$
      DECLARE v_err text; v_state text;
      BEGIN
        PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;
        PERFORM pg_advisory_xact_lock(hashtextextended('vip-paid-invoice:x', 0));
        PERFORM 1 FROM public.vip_subscriptions s WHERE s.user_id = p_user_id;
        BEGIN
          PERFORM public.fn_promo_disburse();
        EXCEPTION WHEN OTHERS THEN
          GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
          IF v_state IN ('40P01', '40001', '55P03', '57014', '53300') THEN RAISE; END IF;
        END;
        INSERT INTO public.financial_alerts (severity, source) VALUES ('critical', 'vip_renewal_promo_chips');
        RETURN '{}'::jsonb;
      END;
      $function$;
      CREATE TRIGGER b_operational_alert_resolved_twin_closes_firing
        AFTER INSERT ON public.operational_alert_events FOR EACH ROW
        WHEN (NEW.status = 'resolved' AND (jsonb_typeof(NEW.payload -> 'resolves_event_ids') = 'array' OR NEW.event_key LIKE '%:resolved'))
        EXECUTE FUNCTION public.fn_operational_alert_resolved_twin_closes_firing();
    `;
    const [parsedSample] = extractFunctionBodies(fixedSample);
    expect(
      functionSwallowsTransientIntoCriticalAlertOrDisburseFailure(
        parsedSample.name,
        parsedSample.body
      )
    ).toBe(false);
    expect(vipFunctionViolatesProfileFirstLockOrder(parsedSample.name, parsedSample.body)).toBe(
      false
    );
    expect(resolvedTwinTriggerDropsResolvesEventIds(fixedSample)).toBe(false);

    const siblingFiles = readdirSync(SIBLING_MIGRATIONS_DIR)
      .filter((f) => /^\d{14}_.*\.sql$/.test(f))
      .sort();
    const postCutoffEntries: Array<{ file: string; dir: string }> = [
      ...files.filter((f) => f >= LAW_CUTOFF).map((file) => ({ file, dir: MIGRATIONS_DIR })),
      ...siblingFiles
        .filter((f) => f >= LAW_CUTOFF && !files.includes(f))
        .map((file) => ({ file, dir: SIBLING_MIGRATIONS_DIR })),
    ].sort((a, b) => a.file.localeCompare(b.file));
    const violations: string[] = [];
    for (const { file, dir } of postCutoffEntries) {
      const sql = readFileSync(join(dir, file), 'utf8');
      if (resolvedTwinTriggerDropsResolvesEventIds(sql)) {
        violations.push(
          `${file}: b_operational_alert_resolved_twin_closes_firing drops resolves_event_ids/:resolved`
        );
      }
      for (const fn of extractFunctionBodies(sql)) {
        if (
          functionSwallowsTransientIntoCriticalAlertOrDisburseFailure(fn.name, fn.body, {
            includeEstateMoneyMutators: file >= ESTATE_MONEY_SUBXACT_CUTOFF,
            includePhase3Functions: file >= PHASE3_LOCK_ORDER_CUTOFF,
          })
        ) {
          violations.push(
            `${file} (${fn.name}): catches WHEN OTHERS without propagating transient SQLSTATEs (40P01, 40001, 55P03, 57014)`
          );
        }
        if (
          vipFunctionViolatesProfileFirstLockOrder(fn.name, fn.body, {
            includePhase3: file >= PHASE3_LOCK_ORDER_CUTOFF,
          })
        ) {
          violations.push(
            `${file} (${fn.name}): violates canonical VIP lock order (must lock public.profiles FOR NO KEY UPDATE / FOR UPDATE first)`
          );
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
