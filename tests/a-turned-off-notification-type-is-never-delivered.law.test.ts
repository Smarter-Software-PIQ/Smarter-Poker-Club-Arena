/**
 * Dan, 2026-12-17: "notifications shouldn't be shown as 'muted' if you shut
 * one off, they should just stop being received if the user doesn't want
 * them."
 *
 * Turning a type off used to write a preference that only the push sender
 * read, so the row was still inserted and the list painted a "Muted" pill on
 * it. The database now drops the insert (ab_notification_type_turned_off,
 * 20261218015640) using a type-to-key map that must stay identical to the
 * client's, and the client hides any row of a turned-off type.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  isNotificationTypeTurnedOff,
  resolveNotificationMuteTarget,
} from '../src/lib/notificationTypeMute';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** The newest migration that defines the SQL map is the one production runs. */
function sqlMap(): Map<string, string> {
  const dir = path.join(ROOT, 'supabase/migrations');
  const file = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .reverse()
    .find((f) =>
      fs
        .readFileSync(path.join(dir, f), 'utf8')
        .includes('FUNCTION public.fn_notification_type_pref_key(')
    );
  expect(file, 'a migration defines fn_notification_type_pref_key').toBeTruthy();
  const src = fs.readFileSync(path.join(dir, file as string), 'utf8');
  const body = src.slice(src.indexOf('FUNCTION public.fn_notification_type_pref_key('));
  const values = body.slice(
    body.indexOf('FROM (VALUES'),
    body.indexOf(') AS m(notification_type, pref_key)')
  );
  const map = new Map<string, string>();
  for (const m of values.matchAll(/\('([a-z0-9_]+)', '([a-z0-9_]+)'\)/g)) map.set(m[1], m[2]);
  return map;
}

function clientMap(): Map<string, string> {
  const src = read('src/lib/notificationTypeMute.ts');
  const block = (name: string) => {
    const m = new RegExp(`const ${name}[^=]*= \\{([\\s\\S]*?)\\n\\};`).exec(src);
    if (!m) throw new Error(`${name} not found`);
    return [...m[1].matchAll(/^\s*([a-z0-9_]+):\s*'([^']*)'/gm)].map((x) => [x[1], x[2]] as const);
  };
  const map = new Map<string, string>();
  for (const [k] of block('LABELS')) map.set(k, k);
  for (const [alias, key] of block('ALIASES')) map.set(alias, key);
  return map;
}

describe('a turned-off notification type is never delivered', () => {
  it('the database drops the insert with the same type-to-key map the client uses', () => {
    const sql = sqlMap();
    const client = clientMap();
    expect(sql.size).toBeGreaterThan(100);
    expect(Object.fromEntries(sql)).toEqual(Object.fromEntries(client));
    for (const [type, key] of client) {
      expect(resolveNotificationMuteTarget({ type })?.key).toBe(key);
    }
  });

  it('the newest migration that changes the map writes it out whole, so the comparison above sees it', () => {
    // 20261223210607 edited the function in place. This law went on reading the
    // body before it, and four types were off in the database and on in the app.
    const dir = path.join(ROOT, 'supabase/migrations');
    const newest = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .reverse()
      .find((f) =>
        /@produces-md5: public\.fn_notification_type_pref_key\(/.test(
          fs.readFileSync(path.join(dir, f), 'utf8')
        )
      );
    expect(read(`supabase/migrations/${newest}`)).toContain(
      'FUNCTION public.fn_notification_type_pref_key('
    );
    expect(sqlMap().get('agent_upgrade_request')).toBe('club_announcement');
    expect(sqlMap().get('home_local_demand')).toBe('home_host_tips');
  });

  it('the trigger stores a turned-off row already read and never drops it', () => {
    const src = read(
      'supabase/migrations/20261218015640_turned_off_notification_types_stop_arriving.sql'
    );
    expect(src).toMatch(
      /CREATE TRIGGER ab_notification_type_turned_off\s+BEFORE INSERT ON public\.notifications/
    );
    const body = src.slice(
      src.indexOf('FUNCTION public.fn_notification_type_turned_off_silences()'),
      src.indexOf('REVOKE ALL ON FUNCTION public.fn_notification_type_turned_off_silences()')
    );
    expect(body).toMatch(
      /push_type_prefs -> v_key = 'false'::jsonb[\s\S]*?NEW\.read := true;[\s\S]*?NEW\.is_read := true;/
    );
    // fn_send_message_once and the receipt-keeping producers read their row back:
    // a dropped row would fail the send itself.
    expect(body).not.toMatch(/RETURN NULL/);
  });

  it('the client hides a turned-off row and never labels it Muted', () => {
    const off = new Set(['daily_challenge']);
    expect(isNotificationTypeTurnedOff({ type: 'daily_challenge' }, off)).toBe(true);
    expect(isNotificationTypeTurnedOff({ type: 'bankroll_challenge_ended' }, off)).toBe(true);
    expect(isNotificationTypeTurnedOff({ type: 'cashout_approved' }, off)).toBe(false);
    expect(isNotificationTypeTurnedOff({ type: 'admin_test' }, new Set(['admin_test']))).toBe(
      false
    );

    for (const rel of [
      'src/pages/NotificationsPage.tsx',
      'src/components/navigation/NotificationDropdown.tsx',
    ]) {
      const src = read(rel);
      if (!rel.endsWith('SettingsPage.tsx'))
        expect(src, rel).toMatch(/isNotificationTypeTurnedOff\(n, mutedTypeKeys\)/);
      expect(src, rel).not.toMatch(/>\s*Muted\s*</);
      expect(src, rel).not.toMatch(/Muted Notification/);
      expect(src, rel).not.toMatch(/mutedPill/);
      expect(src, rel).not.toMatch(/`Muted \(/);
      if (rel.endsWith('NotificationsPage.tsx')) {
        // Every count on the page counts only what the page shows.
        expect(src, rel).toMatch(/All <span>\{deliveredNotifications\.length\}<\/span>/);
        expect(src, rel).not.toMatch(/All <span>\{notifications\.length\}/);
      }
    }
  });
});
