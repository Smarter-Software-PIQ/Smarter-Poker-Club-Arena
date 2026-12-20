/**
 * Dan, 2026-12-17: a notification type he turns off should "just stop being
 * received". Receiving includes the phone. The bell trigger now tells the push
 * path itself (data._push), so no reader of push_outbox can buzz a phone for a
 * turned-off or bell-only type, whatever the dispatcher does.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { resolveNotificationMuteTarget } from '../src/lib/notificationTypeMute';

const ROOT = path.resolve(__dirname, '..');
const MIGRATIONS = path.join(ROOT, 'supabase/migrations');
const SIG = 'FUNCTION public.fn_notification_type_turned_off_silences()';

/** The newest migration that defines the bell trigger function is the one production runs. */
function newestBellTrigger(): { file: string; body: string } {
  const file = fs
    .readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .reverse()
    .find((f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8').includes(SIG));
  expect(file, 'a migration defines the bell trigger function').toBeTruthy();
  const src = fs.readFileSync(path.join(MIGRATIONS, file as string), 'utf8');
  const start = src.indexOf(SIG);
  return { file: file as string, body: src.slice(start, src.indexOf('$body$;', start)) };
}

describe('a turned-off or bell-only notification never queues a phone push', () => {
  it('the newest bell trigger marks turned-off rows _push turned_off', () => {
    const { body } = newestBellTrigger();
    expect(body).toMatch(/fn_notification_pref_off\(v_prefs -> v_key\)/);
    expect(body).toContain("jsonb_build_object('turned_off', true)");
    expect(body).toContain("jsonb_build_object('_push', 'turned_off')");
  });

  it('the newest bell trigger marks bell-only rows _push phone_off and leaves them unread', () => {
    const { body } = newestBellTrigger();
    const phone = body.slice(body.indexOf("v_prefs -> ('phone:' || v_key) = 'false'::jsonb"));
    expect(phone.length).toBeGreaterThan(0);
    expect(phone).toContain("jsonb_build_object('_push', 'phone_off')");
    expect(phone.slice(0, phone.indexOf('END IF;'))).not.toMatch(/NEW\.read\s*:=/);
  });

  it('a producer that already set _push keeps it (message receipts stay message_receipt)', () => {
    const { body } = newestBellTrigger();
    expect(body.match(/NEW\.data ->> '_push' IS NULL/g)?.length).toBe(2);
  });

  it('the push mirror never queues a row whose _push is set', () => {
    const files = fs
      .readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .reverse();
    const file = files.find((f) =>
      /FUNCTION public\.fn_mirror_notification_to_push_outbox\(\)/.test(
        fs.readFileSync(path.join(MIGRATIONS, f), 'utf8')
      )
    );
    expect(file).toBeTruthy();
    const src = fs.readFileSync(path.join(MIGRATIONS, file as string), 'utf8');
    expect(src).toMatch(
      /IF notice\.data IS NOT NULL AND notice\.data->>'_push' IS NOT NULL THEN RETURN NEW; END IF;/
    );
  });

  it('the proof chain runs the real mirror against this migration', () => {
    const chain = fs.readFileSync(
      path.join(ROOT, 'scripts/ci/test-message-notification-intent.py'),
      'utf8'
    );
    const { file } = newestBellTrigger();
    expect(chain).toContain(file);
    expect(chain).toContain('a turned-off type is stored read and never queued for the phone');
    expect(chain).toContain(
      'a bell-only type stays unread in the bell and is never queued for the phone'
    );
  });

  it('the Daily Missions switch is named the way its notification names itself', () => {
    expect(resolveNotificationMuteTarget({ type: 'daily_challenge' })?.label).toBe(
      'Daily Missions'
    );
  });
});
