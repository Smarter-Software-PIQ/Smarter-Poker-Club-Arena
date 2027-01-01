#!/usr/bin/env node
/**
 * THE LEDGER ANCHOR'S STATE REACHES THE ALERT STORE (2026-12-24).
 *
 * docs/attestation/chip-ledger-days.tsv stopped at 2026-11-23 and stayed there
 * for thirty days. The audit said so every hour, on GitHub issue #12186, which
 * nobody triages; public.operational_alert_events, which is triaged, received
 * nothing. This records the same two verdicts there.
 *
 *   behind   days are attested and not in git     LedgerAnchorBehind (warning)
 *   changed  a day is missing or differs          LedgerAnchorChanged (critical)
 *   clean    neither; closes whatever is open
 *
 * One episode is one row: a repeat uses the open row's own key, and a recovery
 * names the key it resolves. Reporting only: it reads and writes nothing else.
 *
 * Usage: node scripts/ci/ledger-anchor-alert.mjs behind <days> | changed | clean
 */
import { pathToFileURL } from 'node:url';
import { supabaseServerHeaders } from './supabase-auth-headers.mjs';

export const SOURCE = 'club-arena.ledger-anchor';
export const BEHIND = 'LedgerAnchorBehind';
export const CHANGED = 'LedgerAnchorChanged';
export const FLEET_TASK_ID = '01a09b86-5ba8-7290-8657-1041f13dd3ca';

/** Pure. The events to record for a verdict, given the open rows of this source. */
export function decide(verdict, days, open, now = new Date()) {
  const at = now.toISOString();
  const row = (alertname) => open.find((o) => o.alertname === alertname);
  const fire = (alertname, severity, summary, extra = {}) => ({
    p_source: SOURCE,
    p_event_key: row(alertname)?.event_key ?? `${alertname}:${at}`,
    p_alertname: alertname,
    p_status: 'firing',
    p_severity: severity,
    p_payload: { summary, ...extra, target_task_id: FLEET_TASK_ID },
  });
  const resolve = (alertname) =>
    open
      .filter((o) => o.alertname === alertname)
      .map((o) => ({
        p_source: SOURCE,
        p_event_key: `${o.event_key}:resolved`,
        p_alertname: alertname,
        p_status: 'resolved',
        p_severity: 'info',
        p_payload: { resolves: o.event_key, resolved_at: at, target_task_id: FLEET_TASK_ID },
      }));

  if (verdict === 'changed') {
    return [
      fire(
        CHANGED,
        'critical',
        'An archived ledger day is missing or differs in hash, row count, sequence bounds or amount without a matching restatement. Check journal coverage and ca_ledger_mutation_log before changing the archive.'
      ),
    ];
  }
  if (verdict === 'behind') {
    if (!Number.isInteger(days) || days < 1)
      throw new Error(`behind needs a day count, got "${days}"`);
    return [
      fire(
        BEHIND,
        'warning',
        `${days} attested chip ledger day(s) are not in docs/attestation/chip-ledger-days.tsv. Append them through a reviewed change.`,
        { days }
      ),
      // The script exits before it can say "behind" when a day has changed.
      ...resolve(CHANGED),
    ];
  }
  if (verdict === 'clean') return [...resolve(BEHIND), ...resolve(CHANGED)];
  throw new Error(`unknown verdict "${verdict}"`);
}

export async function record(verdict, days, { url, key, fetchImpl = fetch, now } = {}) {
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set');
  const headers = supabaseServerHeaders(key, {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  });
  const call = async (path, init) => {
    const res = await fetchImpl(`${url}/rest/v1/${path}`, { headers, ...init });
    // An unreadable answer is never an empty one (CLAUDE.md 10.86).
    if (!res.ok) throw new Error(`${path.split('?')[0]} returned HTTP ${res.status}`);
    return res.json();
  };
  const open = await call(
    `operational_alert_events?select=event_key,alertname&source=eq.${SOURCE}&status=eq.firing&order=id.desc`
  );
  if (!Array.isArray(open)) throw new Error('the open alerts could not be read');
  const events = decide(verdict, days, open, now);
  for (const event of events) {
    const id = await call('rpc/fn_record_operational_alert', {
      method: 'POST',
      body: JSON.stringify(event),
    });
    if (!(Number(id) > 0)) throw new Error('the alert store returned no receipt');
    console.log(`${event.p_status}: ${event.p_alertname} recorded as ${id}`);
  }
  return events;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [verdict, days] = process.argv.slice(2);
  record(verdict, Number(days), {
    url: process.env.SUPABASE_URL,
    key: process.env.SUPABASE_SERVICE_ROLE_KEY,
  }).catch((error) => {
    console.error(`[ledger-anchor-alert] NOT RECORDED: ${error.message}`);
    process.exit(1);
  });
}
