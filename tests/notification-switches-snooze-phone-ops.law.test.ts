/**
 * SNOOZE, PHONE-ONLY AND OPS ALERT SWITCHES (Dan, 2026-12-17: "FULLY BUILD,
 * FIX AND ENHANCE ALL OF THESE"). The client reads a switch exactly as the
 * database does (fn_notification_pref_off, 20261218051241): false is off, a
 * future ISO instant is a snooze, `phone:<key>` = false turns only the phone
 * push off, and an owner operations alert has a switch per alert kind
 * (`ops_<kind>`) so turning one off never silences sign-in security notices.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  labelForNotificationKey,
  listMutedNotificationTargets,
  nextMorning,
  readNotificationSwitches,
  resolveNotificationMuteTarget,
} from '../src/lib/notificationTypeMute';

const ROOT = path.resolve(__dirname, '..');
const SQL = fs.readFileSync(
  path.join(
    ROOT,
    'supabase/migrations/20261218051241_notification_snooze_phone_switch_and_ops_alert_switches.sql'
  ),
  'utf8'
);

describe('a switch means the same thing in the client and the database', () => {
  const now = Date.parse('2026-12-18T05:00:00Z');

  it('false is off, a future snooze is off, an ended or malformed one is on, phone keys never hide', () => {
    const sw = readNotificationSwitches(
      {
        bonus: false,
        club_announcement: '2026-12-18T07:00:00Z',
        achievement: '2026-12-18T04:00:00Z',
        vip: 'tomorrow',
        live: true,
        'phone:seat_open': false,
      },
      now
    );
    expect([...sw.off].sort()).toEqual(['bonus', 'club_announcement']);
    expect(sw.snoozedUntil.get('club_announcement')).toBe('2026-12-18T07:00:00Z');
    expect(sw.snoozedUntil.has('achievement')).toBe(false);
    expect([...sw.phoneOff]).toEqual(['seat_open']);
  });

  it('the database answers the same way', () => {
    const fn = SQL.slice(
      SQL.indexOf('FUNCTION public.fn_notification_pref_off('),
      SQL.indexOf('FUNCTION public.fn_notification_row_pref_key(')
    );
    expect(fn).toMatch(/IF p_value = 'false'::jsonb THEN\s+RETURN true;/);
    expect(fn).toMatch(/jsonb_typeof\(p_value\) = 'string'[\s\S]*?::timestamptz > p_at/);
    // A time-shaped value that is not a time must never raise inside the insert trigger.
    expect(fn).toMatch(/EXCEPTION WHEN OTHERS THEN[\s\S]*?RETURN false;/);
    expect(SQL).toMatch(/fn_notification_pref_off\('"2026-13-45T99:99Z"'::jsonb\)/);
    const trig = SQL.slice(
      SQL.indexOf('FUNCTION public.fn_notification_type_turned_off_silences()')
    );
    expect(trig).toMatch(/fn_notification_row_pref_key\(NEW\.type, NEW\.data\)/);
    expect(trig).toMatch(/fn_notification_pref_off\(np\.push_type_prefs -> v_key\)/);
    expect(trig.slice(0, trig.indexOf('$body$;'))).not.toMatch(/RETURN NULL/);
  });

  it('an ops alert has a switch per kind, never the System switch', () => {
    const t = resolveNotificationMuteTarget({
      type: 'system',
      data: { source: 'owner-real-alert', kind: 'hand_delay' },
    });
    expect(t).toEqual({ key: 'ops_hand_delay', label: 'Ops Alerts: Delay Between Hands' });
    expect(resolveNotificationMuteTarget({ type: 'system', data: {} })?.key).toBe('system');
    expect(labelForNotificationKey('ops_engine_cutover')).toBe('Ops Alerts: Engine Cutover');
    expect(listMutedNotificationTargets(['ops_migrations', 'bonus']).map((x) => x.key)).toEqual([
      'bonus',
      'ops_migrations',
    ]);
    expect(SQL).toMatch(
      /WHEN p_data ->> 'source' = 'owner-real-alert'[\s\S]*?THEN 'ops_' \|\| \(p_data ->> 'kind'\)/
    );
  });

  it('a snooze ends by itself and is capped at 30 days in the database', () => {
    const m = nextMorning(new Date('2026-12-18T23:30:00'));
    expect([m.getFullYear(), m.getMonth(), m.getDate(), m.getHours(), m.getMinutes()]).toEqual([
      2026, 11, 19, 8, 0,
    ]);
    expect(SQL).toMatch(/p_until <= now\(\) OR p_until > now\(\) \+ interval '30 days'/);
  });
});
