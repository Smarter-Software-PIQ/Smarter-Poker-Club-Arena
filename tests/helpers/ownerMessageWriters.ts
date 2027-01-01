import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * EVERY DATABASE FUNCTION THAT CAN PUT A MESSAGE IN FRONT OF AN OWNER (2027-01-01).
 *
 * A writer puts a row in the bell, the push queue or Messenger, itself or through one of the
 * functions that do. It is an owner's when its text also names who an owner is: an owner column, the
 * alert recipients, his conversation, his account, or a type of notice that only he gets.
 */
const DIR = resolve(__dirname, '../../supabase/migrations');
export const SINK =
  /insert\s+into\s+(?:public\.)?(?:notifications|push_outbox|social_messages)\b|\b(?:fn_raise_notification|fn_send_message_once|fn_send_message|fn_ca_money_owner_notice|weekly_close_post)\s*\(/i;
export const OWNER =
  /owner_id|owner_user_id|bug_report_routing|ca_incident_recipients|fn_ca_incident_recipient_ids|reliability_owner_conversation|reliability_settings|'god'|47965354-0e56-43ef-931c-ddaab82af765|fn_ca_money_owner_notice|weekly_close_post|'(?:financial_incident|financial_attestation|financial_digest|guarantee_bank_short|owner_critical_alert|estate_digest|engine_break_failed|platform_admin_alert)'/;
const quiet = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

export interface Body {
  file: string;
  name: string;
  body: string;
}
/** Every function a file writes whole, and what is left of the file without them. */
export function functionsIn(file: string, sql: string): { bodies: Body[]; rest: string } {
  const bodies: Body[] = [];
  let rest = '';
  let at = 0;
  for (const m of sql.matchAll(
    /^CREATE (?:OR REPLACE )?(?:FUNCTION|PROCEDURE)\s+((?:[a-z_]+\.)?[a-z0-9_]+)\s*\(/gim
  )) {
    if (m.index < at) continue;
    const tag = /\bAS\s+(\$[A-Za-z0-9_]*\$)/i.exec(sql.slice(m.index));
    if (!tag) continue;
    const from = m.index + tag.index + tag[0].length;
    const to = sql.indexOf(tag[1], from);
    if (to < 0) continue;
    const name = m[1].toLowerCase();
    bodies.push({
      file,
      name: name.includes('.') ? name : `public.${name}`,
      body: quiet(sql.slice(from, to)),
    });
    rest += sql.slice(at, m.index);
    at = to + tag[1].length;
  }
  return { bodies, rest: quiet(rest + sql.slice(at)) };
}

export const migrationFiles = () =>
  readdirSync(DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
export const migrationText = (file: string) => readFileSync(resolve(DIR, file), 'utf8');

/** The functions, as the newest migration that writes each one whole leaves them. */
export function ownerMessageWriters(): Map<string, Body> {
  const newest = new Map<string, Body | null>();
  for (const file of migrationFiles().reverse()) {
    const sql = migrationText(file);
    for (const m of sql.matchAll(
      /^DROP FUNCTION (?:IF EXISTS )?((?:[a-z_]+\.)?[a-z0-9_]+)\s*(?:\(|;)/gim
    )) {
      const name = m[1].toLowerCase().includes('.')
        ? m[1].toLowerCase()
        : `public.${m[1].toLowerCase()}`;
      if (
        !newest.has(name) &&
        !new RegExp(`FUNCTION (?:public\\.)?${name.replace(/^public\./, '')}\\s*\\(`, 'i').test(
          sql.slice(m.index + m[0].length)
        )
      )
        newest.set(name, null);
    }
    for (const b of functionsIn(file, sql).bodies.reverse())
      if (!newest.has(b.name)) newest.set(b.name, b);
  }
  return new Map(
    [...newest].filter(
      (e): e is [string, Body] => !!e[1] && SINK.test(e[1].body) && OWNER.test(e[1].body)
    )
  );
}
