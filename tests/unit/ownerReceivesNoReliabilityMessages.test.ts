import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// LAW (owner decision 2026-12-09): Dan receives no SmarterPokerOfficial
// reliability messages: no engine health unreachable/recovered, no engine
// drill notices, no AI AGENT NEEDED escalations, no reminders, no cutover
// cycle notes, no reliability pushes. Incidents and handoffs are still
// recorded for agents. The newest definition of each door must stay closed in
// code; a settings flip must not reopen it.

const dir = resolve(__dirname, '../../supabase/migrations');
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

function latestDefinition(fn: string): { file: string; body: string } {
  const head = new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+${fn.replace('.', '\\.')}\\s*\\(`, 'i');
  let found: { file: string; body: string } | undefined;
  for (const file of files) {
    const sql = readFileSync(resolve(dir, file), 'utf8');
    const m = head.exec(sql);
    if (!m) continue;
    const rest = sql.slice(m.index);
    const end = rest.indexOf('$function$;');
    found = { file, body: end > 0 ? rest.slice(0, end) : rest };
  }
  if (!found) throw new Error(`no definition of ${fn}`);
  return found;
}

describe('the owner receives no reliability messages', () => {
  it('the outbox never sends a Messenger DM or a phone push', () => {
    const { file, body } = latestDefinition('smarter_private.reliability_deliver_notifications');
    expect(body, file).not.toMatch(/fn_send_message/i);
    expect(body, file).not.toMatch(/social_messages/i);
    expect(body, file).not.toMatch(/push_outbox/i);
    expect(body, file).toMatch(/owner_dm_off/);
  });

  it('every notification is born suppressed, whatever notify_mode says', () => {
    const { file, body } = latestDefinition('smarter_private.reliability_enqueue_notification');
    expect(body, file).toMatch(/v_state\s+constant\s+text\s*:=\s*'suppressed_observe'/i);
    expect(body, file).not.toMatch(/notify_mode/i);
  });

  it('engine cutover cycle notes are recorded, never messaged', () => {
    const { file, body } = latestDefinition('public.fn_ca_note_cycle_did_not_seal');
    expect(body, file).not.toMatch(/social_messages/i);
    expect(body, file).not.toMatch(/fn_send_message/i);
    expect(body, file).toMatch(/ca_cutover_cycle_notes/);
  });
});
