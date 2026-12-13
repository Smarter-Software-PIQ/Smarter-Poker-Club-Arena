/**
 * The Reliability Controller runs recovery runbooks (owner order 2026-11-19 17:26 Chicago).
 * Four incident classes that escalated as "No automatic recovery exists for this
 * class yet" now have bounded, audited runbooks. Each acts only through its
 * domain's own authority, never silences a class's escalation, and never
 * replaces the root fix. Native proof: scripts/ci/test-reliability-runbooks.py.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { rehearsalSchemaOnlyExemptReason } from '../scripts/ci/window-queue-rehearsal.mjs';

const dir = 'supabase/migrations';
const file = fs
  .readdirSync(dir)
  .find((f) => f.endsWith('_the_controller_runs_recovery_runbooks.sql'));
const sql = file ? fs.readFileSync(`${dir}/${file}`, 'utf8') : '';
const body = (name: string) => {
  const start = sql.indexOf(`FUNCTION smarter_private.${name}(`);
  const end = sql.indexOf('$function$;', start);
  return start < 0 ? '' : sql.slice(start, end);
};

describe('the controller runs recovery runbooks', () => {
  it('exists, is proven natively and declares its schedule as product work', () => {
    expect(file).toBeTruthy();
    expect(sql).toMatch(/^-- periodic-work: /m);
    expect(sql).toContain("cron.schedule('reliability-controller-runbooks', '*/2 * * * *'");
    expect(fs.existsSync('scripts/ci/test-reliability-runbooks.py')).toBe(true);
  });

  it('never silences a class: no runbook row may name eligibility.incident_class', () => {
    expect(sql).toContain("CHECK (NOT (eligibility ? 'incident_class'))");
    const seeds = sql.slice(
      sql.indexOf('INSERT INTO smarter_private.reliability_runbooks'),
      sql.indexOf('ON CONFLICT (key, version)')
    );
    expect(seeds).not.toContain('"incident_class"');
    expect(seeds.match(/'enabled', (true|false),/g)?.length).toBe(4);
  });

  it('every attempt is fenced, budgeted and appended to the incident events', () => {
    const run = body('reliability_runbooks_run');
    expect(run).toContain('command_key');
    expect(run).toContain("'runbook_attempt'");
    expect(run).toContain("'runbook_exhausted'");
    expect(run).toContain('min_interval_seconds');
    expect(run).toContain('max_attempts_per_24h');
    expect(run).toContain('EXCEPTION WHEN query_canceled OR OTHERS');
    expect(run).toContain('s.mutation_paused');
    expect(run).toContain('>= 55');
    // A runbook never moves an incident to verifying or recovered itself.
    expect(run).not.toMatch(/reliability_transition\([^)]*'(verifying|recovered|closed)'/);
  });

  it("the spin fill seats only through the seat door, never a person's board, and creates no board", () => {
    const spin = body('reliability_runbook_spin_seat_first_fill');
    expect(spin).toContain('public.fn_seat_horse_in_seat_first_game(b.id, h.id)');
    expect(spin).toContain('public.fn_horses_at_tournament_reservation_budget()');
    expect(spin).toContain("'skipped_human_present'");
    expect(spin).toContain('public.union_clubs uc WHERE uc.union_id = b.union_id');
    expect(spin.match(/reliability_horse_active_now\(p\.id, v_hour\)/g)?.length).toBe(2);
    // The same arithmetic as the engine's horseHash / isActiveNow.
    const behavior = fs.readFileSync('server/src/services/HorseBehavior.ts', 'utf8');
    expect(behavior).toContain('h = (h * 31 + id.charCodeAt(i)) >>> 0;');
    expect(behavior).toContain('const len = 10 + ((h >>> 5) % 8);');
    expect(sql).toContain('h := (h * 31 + ascii(substr(v_text, i, 1))) % 4294967296;');
    expect(sql).toContain('RETURN ((p_hour_utc - (h % 24) + 24) % 24) < 10 + ((h >> 5) % 8);');
    expect(spin).not.toMatch(/INSERT INTO public\.(tournaments|table_seats|tournament_players)/);
    expect(sql).not.toMatch(/INSERT INTO public\.tournaments/);
  });

  it('the cron proof run is allowlisted, needs fix evidence and runs only in the closed window', () => {
    const cron = body('reliability_runbook_cron_proof_run');
    expect(sql).toContain('"allow_functions": ["fn_ca_alarm_drill"]');
    expect(sql).toContain('"window_from": "04:05", "window_to": "05:55"');
    expect(cron).toContain(
      "v_md5 := md5(pg_get_functiondef(to_regprocedure('public.' || v_fn || '()')));"
    );
    expect(cron).toContain("IF v_fn = 'fn_ca_alarm_drill' THEN");
    // The only dynamic statement reads Supabase's migration history.
    expect(cron.match(/EXECUTE\s/g)?.length).toBe(1);
    expect(cron).toContain("v_history text := 'supabase_migrations.schema_migrations';");
    expect(cron).toContain("EXECUTE 'SELECT max(m.version) FROM ' || v_history || ' m'");
  });

  it('the cutover runbook only reads: no engine swap, no dispatch', () => {
    const cut = body('reliability_runbook_cutover_diagnosis');
    expect(cut).not.toMatch(/dispatches|repository_dispatch|POST/);
    expect(cut).not.toMatch(/INSERT|UPDATE|DELETE/);
    expect(cut).toContain(
      "'certification_request', 'none: no safe dispatch route for the controller'"
    );
  });

  it('the hand gap runbook resolves only its own source, only when every slow hand is intended', () => {
    const gap = body('reliability_runbook_hand_gap_classification');
    expect(gap).toContain(
      "WHERE fa.id = a.id AND fa.source = 'fn_ca_hand_gap_watch' AND NOT fa.resolved"
    );
    expect(gap).toContain('IF v_total > 0 AND v_intended = v_total AND NOT p_dry_run THEN');
    expect(gap).toContain(
      "key IN ('hand_for_hand', 'tournament_break', 'maintenance_break', 'rebuy')"
    );
  });

  it('the PostgreSQL proof follows every hand-delay routing or owner-policy change', () => {
    // An additional migration can replace either side of the decision without
    // editing the original files. Make it part of the native replay in the
    // same PR. Changing the proof also triggers the PostgreSQL runbook job.
    const proof = fs.readFileSync('scripts/ci/test-reliability-runbooks.py', 'utf8');
    const policy = '20261210073140_the_owner_hears_only_money.sql';
    const route = '20261212215714_hand_delays_are_table_liveness_incidents.sql';
    const migrations = fs.readdirSync(dir).filter((n) => n.endsWith('.sql') && n >= policy);
    expect(migrations).toEqual(expect.arrayContaining([policy, route]));
    for (const name of migrations) {
      const source = fs.readFileSync(`${dir}/${name}`, 'utf8').replace(/--[^\n]*/g, '');
      const owner =
        /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+smarter_private\.reliability_owner_hears\s*\(/i;
      const writes =
        /(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+smarter_private\.reliability_(?:alert_classes|runbooks)\b/i;
      const detector = /fn_ca_hand_gap_watch|hand_gap_classification/i;
      if (
        owner.test(source) ||
        (writes.test(source) && detector.test(source.replaceAll('\\_', '_')))
      ) {
        expect(proof, `Replay ${name} in the native routing test`).toContain(name);
      }
    }
    const routing = fs.readFileSync(`${dir}/${route}`, 'utf8');
    expect(routing).toContain(String.raw`'fn\_ca\_hand\_gap\_watch'`);
    expect(routing).toContain(`'table_liveness'`);
    expect(routing).toContain("severity_pattern = '%' AND job_pattern = '%'");
    expect(proof).toContain('20261202180430_reliability_route_login_bridge_probe.sql');
    expect(routing).toContain(`'critical', false, true`);
    // An empty restore has no selector to update. The populated native suite
    // must still reject missing or changed selectors and prove rollback.
    expect(rehearsalSchemaOnlyExemptReason(routing)).toContain('hand_gap_classification v1');
    expect(proof).toContain('missing or changed hand gap selector rolls back the entire migration');
    expect(routing).toMatch(/@live-proof: .*fn_ca_ledger_replay.*hand_gap_classification/);
    expect(proof).toContain("reliability_owner_hears('{gap}')");
    expect(proof).toContain("reliability_owner_hears('{money}')");
  });

  it('a cron proof needs a migration that redefines the function, not one that names it', () => {
    const f = fs
      .readdirSync(dir)
      .find((n) => n.endsWith('_a_cron_proof_needs_a_migration_that_redefines_the_function.sql'));
    const later = f ? fs.readFileSync(`${dir}/${f}`, 'utf8') : '';
    expect(later).toContain('A FIX REDEFINES THE FUNCTION (20261120011743)');
    expect(later).toContain(
      "' WHERE m.version > $1 AND array_to_string(m.statements, '' '') ~* $2'"
    );
    expect(later).toContain(
      "'(function\\s+(public\\.)?' || v_fn || '\\s*\\()|(pg_get_functiondef\\(\\s*''(public\\.)?' || v_fn || '\\(\\)'')'"
    );
  });

  it('the escalation names the runbook instead of claiming none exists', () => {
    expect(sql).toContain('coalesce(smarter_private.reliability_runbook_line(i.id)');
    expect(sql).toMatch(/@live-proof: .*reliability_runbook_line\(i\.id\)/);
  });
});
