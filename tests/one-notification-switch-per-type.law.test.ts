/**
 * ONE NOTIFICATION SWITCH PER TYPE (Dan, 2026-12-17).
 *
 * Two stores answered "is this type on?": the bell's switch
 * (notification_preferences.push_type_prefs) and the older per-category
 * columns of user_notification_preferences, written by four other screens and
 * read by the daily-missions producer and World Hub's push gate. They could
 * disagree, so a category could be "off" in Settings and "on" in the bell.
 * 20261218044832 makes them move together in the database: the bell writes
 * the column, and an explicit column change writes the bell's switch.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const FILE = 'supabase/migrations/20261218044832_one_notification_switch_per_type.sql';
const src = fs.readFileSync(path.join(ROOT, FILE), 'utf8');

/** World Hub src/lib/push/push-prefs.js LEGACY_PREF_COLUMN on 2026-12-17, plus daily_challenges. */
const WORLD_HUB_LEGACY = [
  ['new_message', 'messenger_alerts'],
  ['incoming_call', 'messenger_alerts'],
  ['missed_call', 'messenger_alerts'],
  ['friend_request', 'friend_activity'],
  ['friend_accept', 'friend_activity'],
  ['new_follow', 'friend_activity'],
  ['mention', 'social_mentions'],
  ['like', 'home_game_post_likes'],
  ['comment', 'home_game_post_comments'],
  ['live', 'live_notifications'],
  ['live_invite', 'live_notifications'],
  ['live_gift', 'live_notifications'],
  ['home_game_new', 'home_game_new_game_posted'],
  ['home_game_rsvp', 'home_game_rsvp_confirmations'],
  ['home_game_reminder', 'home_game_reminders'],
  ['home_game_cancelled', 'home_game_cancellations'],
  ['home_group_announcement', 'home_game_announcements'],
  ['home_group_request', 'home_game_host_requests'],
  ['tournament_starting', 'tournament_reminders'],
  ['late_reg_closing', 'tournament_reminders'],
  ['venue_alert', 'venue_alerts'],
  ['club_announcement', 'club_updates'],
  ['diamond_received', 'diamond_rewards'],
  ['bonus', 'diamond_rewards'],
  ['daily_challenge', 'daily_mission_reminders'],
  ['daily_challenge', 'daily_challenges'],
];

describe('one notification switch per type', () => {
  it("the database map is World Hub's legacy map", () => {
    const body = src.slice(src.indexOf('FUNCTION public.fn_notification_legacy_pref_map()'));
    const values = body.slice(
      body.indexOf('FROM (VALUES'),
      body.indexOf(') AS m(pref_key, legacy_column)')
    );
    const pairs = [...values.matchAll(/\('([a-z_]+)', '([a-z_]+)'\)/g)].map((m) => [m[1], m[2]]);
    expect(pairs.map((p) => p.join(':')).sort()).toEqual(
      WORLD_HUB_LEGACY.map((p) => p.join(':')).sort()
    );
  });

  it('the bell writes the column, and only turns a shared column off when every type it covers is off', () => {
    const fn = src.slice(
      src.indexOf('CREATE OR REPLACE FUNCTION public.set_push_type_pref('),
      src.indexOf('REVOKE ALL ON FUNCTION public.set_push_type_pref')
    );
    expect(fn).toMatch(/set_config\('ca\.notif_pref_sync', 'on', true\)/);
    expect(fn).toMatch(/IF p_enabled THEN[\s\S]*?SET %I = true/);
    expect(fn).toMatch(
      /ELSIF NOT EXISTS \([\s\S]*?o\.legacy_column = v_col[\s\S]*?IS DISTINCT FROM 'false'::jsonb[\s\S]*?SET %I = false/
    );
    // A legacy row is never created: a missing row means "everything allowed" to World Hub's gate.
    expect(fn).not.toMatch(/INSERT INTO public\.user_notification_preferences/);
  });

  it("an explicit change of a column writes the bell switch, and never echoes the bell's own write", () => {
    expect(src).toMatch(
      /CREATE TRIGGER ab_notification_legacy_prefs_follow\s+AFTER UPDATE ON public\.user_notification_preferences/
    );
    const fn = src.slice(
      src.indexOf('FUNCTION public.fn_notification_legacy_prefs_follow()'),
      src.indexOf('REVOKE ALL ON FUNCTION public.fn_notification_legacy_prefs_follow')
    );
    expect(fn).toMatch(/current_setting\('ca\.notif_pref_sync', true\) = 'on'[\s\S]*?RETURN NULL/);
    expect(fn).toMatch(
      /WHERE v_old -> m\.legacy_column IS DISTINCT FROM v_new -> m\.legacy_column/
    );
    // No backfill of today's values: several columns default to false.
    expect(src).not.toMatch(/AFTER INSERT/);
  });
});
