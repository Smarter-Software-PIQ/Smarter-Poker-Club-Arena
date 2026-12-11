/**
 * LAW - AN SSD WATCH EPISODE IS PROVED BY ITS EXACT ROW (2026-12-11)
 *
 * Incident d7a9fe27 (Ssd2LowFreeSpace) sat stale_unverified after ssd-watch
 * ended its original row 454582 in place on a measured recovery:
 * smarter_private.reliability_proved_source_resolution is an allowlist of
 * sources and mac-studio.ssd-watch was not on it, so reliability_transition
 * refused stale_unverified -> verifying and the incident was closed by hand.
 *
 * Migration 20261211142136 adds the source on exact-row terms only: every
 * member that fired since the incident opened is resolved, names its original
 * row (episode row:<id>, member key = that row's source and event key), and that
 * row was ended either by ssd-watch's measured recovery no earlier than the
 * member's last firing or carries a verified proof. An appended :resolved row,
 * age or silence proves nothing.
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus, migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = migrationNames()
  .filter((n) => n.endsWith('_an_ssd_watch_episode_is_proved_by_its_exact_row.sql'))
  .at(-1);
if (!NAME) throw new Error('the ssd-watch exact-row proof migration is missing');
const MIG = migrationText(NAME);
const VERSION = NAME.slice(0, 14);

const between = (s: string, a: string, b: string): string => {
  const i = s.indexOf(a);
  const j = s.indexOf(b, i + a.length);
  if (i < 0 || j < 0) throw new Error(`window ${a} .. ${b} not found`);
  return s.slice(i + a.length, j);
};

describe('an ssd-watch episode is proved by its exact row', () => {
  it('pins the proof by preimage and postimage in one bounded transaction', () => {
    expect(MIG).toContain(
      "'smarter_private.reliability_proved_source_resolution(uuid)',\n  'fcc8479080bf3c772397d9a96a60b233', '8205d2a0fbc6dd5151368a30d462229c'"
    );
    expect(MIG).toMatch(/^BEGIN;$/m);
    expect(MIG).toMatch(/^COMMIT;$/m);
    expect(MIG).toContain('IF md5(v_def) = p_after THEN');
    expect(MIG).toMatch(/^-- @live-proof: .*mac-studio\.ssd-watch/m);
  });

  it('adds the branch at the tail of the existing branches, which it must keep', () => {
    expect(between(MIG, '$o1$', '$o1$')).toContain("fa.resolution ILIKE 're-measured%'");
    const kept = between(MIG, 'DO $branches_kept$', 'END $branches_kept$;');
    expect(kept).toContain("'ca-stall-watch'");
    expect(kept).toContain("e.alertname='TableStoppedDealing'");
    expect(kept).toContain("i.source='financial-alerts'");
    expect(kept).toContain("RAISE EXCEPTION 'the proof lost a branch it must keep'");
  });

  it('proves an episode only by its exact original row', () => {
    const n1 = between(MIG, '$n1$', '$n1$');
    expect(n1).toContain("OR (i.source='mac-studio.ssd-watch'");
    expect(n1).toContain("i.alertname IN ('SsdVolumeUnusable','Ssd2LowFreeSpace')");
    // at least one member fired since the incident opened, and none is unproved
    expect(n1).toMatch(
      /AND EXISTS \(\s*SELECT 1 FROM smarter_private\.reliability_alert_members m\s*WHERE m\.fingerprint=i\.fingerprint AND m\.last_firing_at>=i\.opened_at\)/
    );
    expect(n1).toContain('AND NOT EXISTS (');
    expect(n1).toContain("m.status='resolved'");
    expect(n1).toContain("m.episode ~ '^row:[0-9]+$'");
    expect(n1).toContain('e.id=substr(m.episode,5)::bigint');
    expect(n1).toContain("m.member_key=e.source||':'||e.event_key");
    expect(n1).toContain("e.source='mac-studio.ssd-watch' AND e.alertname=i.alertname");
    expect(n1).toContain("e.status='resolved'");
  });

  it('accepts a verified proof or the measured exact-row recovery, never age or an appended row', () => {
    const n1 = between(MIG, '$n1$', '$n1$');
    expect(n1).toContain("(public.fn_sp_original_alert_proof(e.id)->>'verified')::boolean IS TRUE");
    expect(n1).toContain("e.payload->>'resolution'='ssd-watch measured this condition clear'");
    expect(n1).toContain("(e.payload->>'resolved_at')::timestamptz>=m.last_firing_at");
    expect(n1).not.toMatch(/:resolved/);
    expect(n1).not.toMatch(/interval|now\(\)|updated_at/i);
  });

  it('admits resolutions already received only through the proof and the guarded transition', () => {
    const block = between(MIG, 'DO $received_ssd_resolutions$', 'END $received_ssd_resolutions$;');
    expect(block).toContain("i.status = 'stale_unverified' AND i.source = 'mac-studio.ssd-watch'");
    expect(block).toContain('smarter_private.reliability_proved_source_resolution(i.id)');
    expect(block).toContain("smarter_private.reliability_transition(r.id, 'verifying',");
    expect(MIG).not.toMatch(/UPDATE\s+smarter_private\.reliability_incidents/i);
    expect(MIG).not.toMatch(/UPDATE\s+public\.operational_alert_events/i);
  });

  it('no later migration redefines the proof without the ssd-watch branch', () => {
    for (const m of migrationCorpus()) {
      if (m.name.slice(0, 14) <= VERSION) continue;
      const touches =
        /FUNCTION\s+smarter_private\.reliability_proved_source_resolution\s*\(/i.test(m.sql) ||
        /'smarter_private\.reliability_proved_source_resolution\(uuid\)'\s*,\s*\n?\s*'[0-9a-f]{32}'/.test(
          m.sql
        );
      if (!touches) continue;
      expect(m.sql, m.name).toContain("i.source='mac-studio.ssd-watch'");
    }
  });
});
