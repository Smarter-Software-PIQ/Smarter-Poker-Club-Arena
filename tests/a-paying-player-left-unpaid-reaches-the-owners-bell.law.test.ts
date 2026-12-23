/**
 * LAW: A PAYING PLAYER LEFT UNPAID REACHES THE OWNER'S BELL (owner ruling,
 * Dan, 2026-12-22: "I should get a notification alert for anything like this
 * that needs my attention or review").
 *
 * On 2026-12-22 a player paid the 1 USD VIP signup, the 25 promo chips were
 * not paid, the alert was recorded as critical, and nothing reached the
 * owner's bell. The bell route pages only alert names hard-listed in
 * fn_ca_owner_page_kind, the paid-signup alerts were never added to it, and
 * nothing required a new money alert to have an owner route. The Reliability
 * Controller, narrowed on 2026-12-10 to one Messenger summary a day, told him
 * only that agents were working a "money integrity" incident.
 *
 * Migration 20261222171337 adds the missing route at the delivery step that
 * already owns owner money messages. This law reads the NEWEST definition of
 * every door in supabase/migrations, so a later migration that closes the
 * route, makes it noisy, or lets it touch money fails here. It also refuses a
 * later migration that raises a critical money alert naming a player without
 * registering its route.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const ROOT = '20261222171337_a_paying_player_left_unpaid_reaches_the_owners_bell.sql';
const ROOT_VERSION = ROOT.slice(0, 14);
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const rootSql = readFileSync(join(DIR, ROOT), 'utf8');
const newer = files.filter((f) => f.slice(0, 14) >= ROOT_VERSION);
const newerSql = new Map(newer.map((f) => [f, readFileSync(join(DIR, f), 'utf8')]));

function latest(fn: string): { file: string; body: string } {
  const head = new RegExp(
    `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+${fn.replace(/\./g, '\\.')}\\s*\\(`,
    'i'
  );
  let found: { file: string; body: string } | undefined;
  // The root migration defines every door this law reads, so the newest
  // definition is in the root or a later file: nothing older is read.
  for (const [file, sql] of newerSql) {
    const m = head.exec(sql);
    if (!m) continue;
    const rest = sql.slice(m.index);
    const end = rest.search(/\$(function|fn)\$;/);
    found = { file, body: end > 0 ? rest.slice(0, end) : rest };
  }
  if (!found) throw new Error(`no definition of ${fn}`);
  return found;
}

/** Every route a migration from the root onward registers (latest row per route_key wins). */
function registeredRoutes(): {
  routeKey: string;
  source: string;
  alertname: string | null;
  prefix: boolean;
  ownerHears: boolean;
  store: string;
}[] {
  const byKey = new Map<
    string,
    {
      routeKey: string;
      source: string;
      alertname: string | null;
      prefix: boolean;
      ownerHears: boolean;
      store: string;
    }
  >();
  for (const sql of newerSql.values()) {
    for (const stmt of sql.matchAll(
      /INSERT\s+INTO\s+smarter_private\.owner_attention_routes\b[\s\S]*?;\n/gi
    )) {
      for (const row of stmt[0].matchAll(
        /\(\s*'([a-z0-9_]+)'\s*,\s*'(financial_alerts|operational_alert_events)'\s*,\s*'([^']+)'\s*,\s*(true|false)\s*,\s*(NULL|'[^']*')\s*,\s*(true|false)/g
      )) {
        byKey.set(row[1], {
          routeKey: row[1],
          store: row[2],
          source: row[3],
          prefix: row[4] === 'true',
          alertname: row[5] === 'NULL' ? null : row[5].slice(1, -1),
          ownerHears: row[6] === 'true',
        });
      }
    }
  }
  return [...byKey.values()];
}

describe('a paying player left unpaid reaches the owner bell', () => {
  it('the root migration is one transaction, pinned to the body it replaces, proved before commit', () => {
    expect(rootSql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(rootSql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(rootSql).toMatch(/^-- @live-proof: /m);
    expect(rootSql).not.toMatch(/[–—]/);
    expect(rootSql).toContain("IS DISTINCT FROM '06917c9bf038e6899d7763c64a859a54' THEN");
    for (const target of [
      'smarter_private.reliability_owner_attention_notices',
      'smarter_private.reliability_deliver_notifications',
    ]) {
      expect(rootSql).toContain(`-- @probe-for: ${target}`);
    }
    expect(rootSql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.reliability_owner_attention_notices(timestamptz) FROM PUBLIC, anon, authenticated;'
    );
    for (const table of ['owner_attention_routes', 'owner_attention_notices']) {
      expect(rootSql).toContain(
        `REVOKE ALL ON smarter_private.${table} FROM PUBLIC, anon, authenticated;`
      );
      expect(rootSql).toContain(`ALTER TABLE smarter_private.${table} ENABLE ROW LEVEL SECURITY;`);
    }
  });

  it('the alerts that went unheard are routed to the owner under a plain title', () => {
    const routes = registeredRoutes();
    for (const source of [
      'vip_signup_promo_chips',
      'vip_signup_promo_diamonds',
      'fn_payout_guarantee_check',
    ]) {
      const route = routes.find((r) => r.store === 'financial_alerts' && r.source === source);
      expect(route, `${source} has no owner attention route`).toBeDefined();
      expect(route!.ownerHears, `${source} is routed away from the owner`).toBe(true);
    }
    const stripeDispute = routes.find(
      (r) =>
        r.store === 'operational_alert_events' &&
        r.source === 'worldhub.stripe-webhook' &&
        r.alertname === 'StripeChargeDisputeCreated'
    );
    expect(stripeDispute?.ownerHears).toBe(true);
    // Owner ruling 2026-12-23: VIP membership, 500 Diamonds and 25 promo chips
    // (or automatic card-reuse refund/cancellation) settle automatically;
    // webhook retry telemetry never asks the owner to manually verify receipts.
    const stripeVipRetry = routes.find((r) => r.routeKey === 'stripe_vip_payment_unconfirmed');
    expect(stripeVipRetry?.ownerHears).toBe(false);
    expect(rootSql).toContain("'25 Promo Chips Not Paid After A Paid Signup'");
    // A route title names a problem, never a recovery.
    expect(rootSql).toContain("CHECK (title IS NULL OR title !~* '(resolved|cleared|recovered)')");
  });

  it('one notice per alert: the ledger is keyed by the alert and written before the bell row', () => {
    expect(rootSql).toContain('PRIMARY KEY (alert_store, alert_key)');
    const { file, body } = latest('smarter_private.reliability_owner_attention_notices');
    expect(body, file).toContain('ON CONFLICT (alert_store, alert_key) DO NOTHING;');
    expect(body, file).toMatch(
      /WHERE NOT EXISTS \(SELECT 1 FROM smarter_private\.owner_attention_notices n\s+WHERE n\.alert_store = c\.alert_store AND n\.alert_key = c\.alert_key\)/
    );
    const ledger = body.indexOf("'notified', v_title, v_body, 0, v_now)");
    const bell = body.indexOf('INSERT INTO public.notifications');
    expect(ledger).toBeGreaterThan(0);
    expect(bell).toBeGreaterThan(ledger);
    // A bell row that was not stored undoes the ledger row, so it is retried.
    expect(body, file).toContain('RETURNING id INTO v_note;');
    expect(body, file).toContain("RAISE EXCEPTION 'the bell stored no notification for % %'");
  });

  it('only an alert that is still open after its hold is announced, and nothing is sent when it closes', () => {
    const { file, body } = latest('smarter_private.reliability_owner_attention_notices');
    expect(body, file).toContain('WHERE NOT f.resolved');
    expect(body, file).toContain("AND f.severity = 'critical'");
    expect(body, file).toContain(
      'rt.owner_hears AND f.created_at <= v_now - make_interval(secs => rt.hold_seconds)'
    );
    expect(body, file).toContain("AND e.status = 'firing'");
    expect(body, file).toContain(
      'AND e.received_at <= v_now - make_interval(secs => o.hold_seconds)'
    );
    expect(rootSql).toContain('CHECK (hold_seconds BETWEEN 60 AND 86400)');
    expect(body, file).not.toMatch(/'[^']*\b(Cleared|Resolved|Recovered)\b[^']*'/);
  });

  it('no floods: three individual notices an hour, then one covering notice at most hourly', () => {
    const { file, body } = latest('smarter_private.reliability_owner_attention_notices');
    expect(body, file).toContain('c_per_hour CONSTANT integer := 3;');
    expect(body, file).toContain("c_digest_every CONSTANT interval := interval '1 hour';");
    expect(body, file).toMatch(/IF v_room <= 0 THEN\s+v_waiting := v_waiting \|\|/);
    expect(body, file).toContain('AND n.notified_at > v_now - c_digest_every');
    expect(body.match(/INSERT INTO public\.notifications/g), file).toHaveLength(2);
  });

  it('the notice is plain, names the player and the reason, and a test account is never announced', () => {
    const { file, body } = latest('smarter_private.reliability_owner_attention_notices');
    expect(body, file).toContain(
      "'Needs Your Review: ' || coalesce(r.title, 'Money Alert Naming A Player')"
    );
    expect(body, file).toContain("'Player: ' || v_name || '.'");
    expect(body, file).toContain("'Reason: held by the chip-dumping rule.'");
    expect(body, file).toContain("'It is still open and waiting for your review.'");
    expect(body, file).toContain('public.fn_ca_is_fixture_account(v_player)');
    expect(body, file).toContain("'fixture_player'");
    // Engineering words never reach the owner.
    expect(body, file).not.toMatch(/AI AGENT NEEDED|money integrity|incident id|handoff/i);
  });

  it('it reads alerts and writes notifications; it never pays, credits, rules or closes anything', () => {
    const { file, body } = latest('smarter_private.reliability_owner_attention_notices');
    expect(body, file).not.toMatch(
      /chip_ledger|wallet|balance|vip_signup_promo_awards|fn_sp_vip_signup|disburse|chip_dumping_rule|club_members/i
    );
    expect(body, file).not.toMatch(/UPDATE\s+public\./i);
    expect(body, file).not.toMatch(/DELETE\s+FROM/i);
    const writes = [...body.matchAll(/INSERT\s+INTO\s+([a-z_.]+)/gi)].map((m) => m[1]);
    expect(new Set(writes)).toEqual(
      new Set(['smarter_private.owner_attention_notices', 'public.notifications'])
    );
    expect(body, file).not.toMatch(/push_outbox|fn_send_message|social_messages|cron\.schedule/);
  });

  it('the existing outbox step asks for the notices, and their failure never blocks the summary', () => {
    const { file, body } = latest('smarter_private.reliability_deliver_notifications');
    expect(body, file).toMatch(
      /IF p_only_id IS NULL THEN\s+v_summary := smarter_private\.reliability_owner_money_summary\(NULL\);[\s\S]*?BEGIN\s+v_attention := smarter_private\.reliability_owner_attention_notices\(NULL\);\s+EXCEPTION WHEN OTHERS THEN/
    );
    expect(body, file).toContain("'owner_attention', v_attention");
    expect(body, file).toContain("coalesce((v_attention->>'failed')::integer, 0)");
    // No new scheduled job carries this (docs/agent-policy/HARDENING.md).
    for (const [name, sql] of newerSql) {
      if (/owner_attention/.test(sql)) {
        expect(sql, `${name} schedules a job for owner attention`).not.toMatch(/cron\.schedule/);
      }
    }
  });

  it('HARDENING: a money alert naming a player with no route still reaches the bell', () => {
    const { file, body } = latest('smarter_private.reliability_owner_attention_notices');
    expect(body, file).toContain('UNROUTED_MONEY_ALERT_NAMING_A_PLAYER');
    expect(body, file).toMatch(
      /CASE WHEN rt\.route_key IS NULL[\s\S]*?THEN coalesce\(f\.context \? 'user_id', false\) AND f\.created_at <= v_now - c_unrouted_hold/
    );
    expect(body, file).toContain("c_unrouted_hold CONSTANT interval := interval '15 minutes';");
  });

  it('HARDENING: a new critical money alert that names a player registers its owner route', () => {
    const routes = registeredRoutes().filter((r) => r.store === 'financial_alerts');
    const routed = (source: string): boolean =>
      routes.some((r) => (r.prefix ? source.startsWith(r.source) : r.source === source));
    for (const [name, sql] of newerSql) {
      const declared = [...sql.matchAll(/^-- @owner-attention-route: (\S+)/gm)].map((m) => m[1]);
      for (const stmt of sql.matchAll(
        /INSERT\s+INTO\s+(?:public\.)?financial_alerts\b[\s\S]*?;/gi
      )) {
        const text = stmt[0];
        if (!/'critical'/.test(text) || !/user_id/.test(text)) continue;
        const literal = /'critical'\s*,\s*'([^']+)'/.exec(text);
        const sources = literal ? [literal[1]] : declared;
        expect(
          sources.length,
          `${name} raises a critical money alert naming a player whose source this law cannot read; name it on a line "-- @owner-attention-route: <source>"`
        ).toBeGreaterThan(0);
        for (const source of sources) {
          expect(
            routed(source),
            `${name} raises the critical money alert "${source}" naming a player with no row in smarter_private.owner_attention_routes. Add one (owner_hears true with a plain title, or false with the reason agents handle it).`
          ).toBe(true);
        }
      }
    }
  });

  it('the route is not dropped by any later migration', () => {
    for (const [name, sql] of newerSql) {
      if (name === ROOT) continue;
      expect(sql, `${name} drops the owner attention function`).not.toMatch(
        /DROP\s+FUNCTION[^;]*reliability_owner_attention_notices/i
      );
      expect(sql, `${name} drops an owner attention table`).not.toMatch(
        /DROP\s+TABLE[^;]*owner_attention_(routes|notices)/i
      );
      expect(sql, `${name} removes owner attention routes`).not.toMatch(
        /(DELETE\s+FROM|TRUNCATE)\s+(?:TABLE\s+)?smarter_private\.owner_attention_routes/i
      );
    }
  });
});
