/**
 * AN ENGINE ALARM NEVER WAITS BEHIND THE HOURLY MESSAGE CAP
 * (owner order 2026-12-03: "if the engine goes down, you get a message within
 * a minute with the cause").
 *
 * On 2026-12-09 a flapping public domain queued sixteen engine outages behind
 * the Reliability Controller's shared cap of six Messenger messages an hour;
 * they kept arriving hours after the engine was fine, and a staged drill
 * waited behind them. Migration 20261209210651 makes the outside engine
 * watch's messages (source engine-crash-alarm) latest-state-wins, free of the
 * shared cap while fewer than four of their stream went out in 30 minutes, and
 * first in the queue. Every other alarm keeps the cap exactly as it was.
 *
 * SUPERSEDED IN PART (owner decision 2026-12-10, "NARROW", migration
 * 20261210073140): the owner now hears only critical money-integrity
 * incidents, in one daily summary. Engine watch messages are recorded for
 * agents and never sent, which is stronger than any cap exemption; the
 * later-migration check below accepts that policy in place of the exemption.
 *
 * This law keeps that from silently regressing: the edits stay in the
 * delivery function, 'superseded' stays a state, observe mode still silences
 * the watch, and no later migration replaces the function without them.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sliceBetween, sliceDollarQuoted } from './helpers/sourceWindow';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const ROOT = '20261209210651_an_engine_alarm_never_waits_behind_the_hourly_message_cap.sql';
const files = readdirSync(DIR)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();
const sql = readFileSync(join(DIR, ROOT), 'utf8');
const fn = sliceDollarQuoted(sql, '$fn$');
const SUPERSEDE = "last_error = 'superseded by newer engine alarm notification '";
const BYPASS = 'IF v_engine_stream IS NULL OR v_engine_recent >= 4 THEN';
const OWNER_HEARS_ONLY_MONEY = '20261210073140_the_owner_hears_only_money.sql';

describe('an engine alarm never waits behind the hourly message cap', () => {
  it('is one transaction with a live proof, pinned to the production body it edits', () => {
    expect(sql).toMatch(/^-- @live-proof: /m);
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql.trim()).toMatch(/COMMIT;$/);
    expect(sql).not.toMatch(/[–—]/);
    expect(sql).toContain("IS DISTINCT FROM '1249f403aae66ff763e5ce276dc04cad' THEN");
    expect(sql).toContain('-- @probe-for: smarter_private.reliability_deliver_notifications');
  });

  it("adds 'superseded' to the notification states and keeps every earlier state", () => {
    const check = sliceBetween(sql, 'ADD CONSTRAINT reliability_notifications_state_check', ';');
    for (const state of [
      'queued',
      'suppressed_observe',
      'rate_limited',
      'persisted_in_messenger',
      'failed',
      'superseded',
    ]) {
      expect(check).toContain(`'${state}'`);
    }
  });

  it('supersedes an unsent engine watch message by a newer one of the same stream, and nothing else', () => {
    const update = sliceBetween(
      fn,
      'UPDATE smarter_private.reliability_notifications o',
      "AND o.state IN ('queued', 'rate_limited');"
    );
    expect(update).toContain("SET state = 'superseded'");
    expect(update).toContain(SUPERSEDE);
    expect(update).toContain("WHERE oi.source = 'engine-crash-alarm'");
    expect(update).toContain("WHERE i2.source = 'engine-crash-alarm'");
    expect(update).toContain("split_part(i2.group_key, '|', 1) = split_part(oi.group_key, '|', 1)");
    expect(update).toContain('AND n2.id > o2.id');
    expect(update).toContain("o2.kind <> 'validation'");
    // It runs only after the settings row is held, so two deliveries never race it.
    expect(fn.indexOf("RETURN jsonb_build_object('skipped', 'busy');")).toBeLessThan(
      fn.indexOf(SUPERSEDE)
    );
  });

  it('keeps the shared hourly cap for every other alarm and frees the engine watch only up to four messages in 30 minutes', () => {
    const loop = sliceBetween(fn, '  LOOP\n', '    BEGIN\n      IF v_conversation IS NULL THEN');
    // observe mode is decided first and still silences the engine watch.
    expect(loop.indexOf("IF s.notify_mode = 'observe' THEN")).toBeLessThan(
      loop.indexOf('v_engine_stream := NULL;')
    );
    expect(loop).toContain("WHERE ei.id = r.incident_id AND ei.source = 'engine-crash-alarm';");
    expect(loop).toContain("AND n.sent_at > clock_timestamp() - interval '30 minutes';");
    expect(loop).toContain("AND split_part(ei.group_key, '|', 1) = v_engine_stream");
    expect(loop).toContain(BYPASS);
    const cap = sliceBetween(loop, BYPASS, '      END IF;\n    END IF;');
    expect(cap).toContain('IF v_sent_hour >= s.max_dm_per_hour THEN');
    expect(cap).toContain("SET state = 'rate_limited', last_error = 'max_dm_per_hour reached'");
    expect(cap).toContain("AND n.sent_at > clock_timestamp() - interval '1 hour';");
  });

  it('takes engine watch messages first when a tick drains the queue', () => {
    const pick = sliceBetween(fn, 'FOR r IN', 'LOOP');
    expect(pick).toContain("ei.source = 'engine-crash-alarm'");
    expect(pick).toContain('IS TRUE DESC,');
    expect(pick).toContain('FOR UPDATE OF n SKIP LOCKED');
  });

  it('is still service-only', () => {
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.reliability_deliver_notifications(integer, bigint) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION smarter_private.reliability_deliver_notifications(integer, bigint) TO service_role;'
    );
    expect(fn).toContain(
      "RAISE EXCEPTION 'smarter_private.reliability_deliver_notifications is service-only'"
    );
  });

  it('is not undone by any later migration', () => {
    for (const f of files.filter((name) => name > ROOT)) {
      const later = readFileSync(join(DIR, f), 'utf8');
      if (
        /FUNCTION\s+smarter_private\.reliability_deliver_notifications\s*\(/.test(later) &&
        /CREATE\s+(OR\s+REPLACE\s+)?FUNCTION\s+smarter_private\.reliability_deliver_notifications/.test(
          later
        )
      ) {
        // THE OWNER HEARS ONLY MONEY (owner decision 2026-12-10, migration
        // 20261210073140): engine watch messages are no longer sent at all,
        // so there is nothing left to supersede or to exempt from a cap. A
        // replacement must then keep that stronger rule (pinned by
        // tests/the-owner-hears-only-money.law.test.ts) instead.
        if (f >= OWNER_HEARS_ONLY_MONEY) {
          expect(
            later,
            `${f} replaces the delivery function without the owner-hears-only-money policy`
          ).toContain('smarter_private.reliability_owner_hears(n.incident_id)');
          expect(later, `${f} lets the delivery function send by itself`).not.toMatch(
            /public\.fn_send_message_once\(\s*v_conversation/
          );
        } else {
          expect(
            later,
            `${f} replaces the delivery function without the engine watch's supersede`
          ).toContain(SUPERSEDE);
          expect(
            later,
            `${f} replaces the delivery function without the engine watch's cap exemption`
          ).toContain(BYPASS);
        }
      }
      expect(later, `${f} drops the delivery function`).not.toMatch(
        /DROP\s+FUNCTION[^;]*reliability_deliver_notifications/
      );
      if (/reliability_notifications_state_check/.test(later)) {
        expect(later, `${f} rewrites the notification states without 'superseded'`).toMatch(
          /'superseded'/
        );
      }
    }
  });
});
