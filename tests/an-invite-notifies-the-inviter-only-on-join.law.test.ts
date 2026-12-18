/**
 * LAW: AN INVITE NOTIFIES THE INVITER ONLY ON JOIN (2026-12-02).
 *
 * Dan, 2026-12-02 16:12 Chicago, looking at three notices for one invited
 * player (created an account, verified their phone, joined KINGS CLUB):
 * "I DON'T NEED THE FIRST 2 NOTIFICATIONS THAT WERE SENT, ONLY THE ONE THAT
 * TELL ME WHEN A PLAYER JOINED KINGS CLUB."
 *
 * What this pins:
 *   1. The newest definition of every function in supabase/migrations sends
 *      an invite notice of exactly one type: club_invite_joined.
 *   2. fn_club_invite_notify itself refuses every other type, so a caller
 *      nobody has written yet cannot bring the signup or verified notice back.
 *
 * Native proof: scripts/ci/test-recorded-referral-placement.py composes the
 * current functions and exercises the real notification and push receipts.
 * The source checks below do not substitute for that database proof.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const SELF = '20261202221439_club_invite_notifies_the_inviter_only_on_join.sql';

/** name -> body of the newest CREATE [OR REPLACE] FUNCTION for it. */
function newestBodies(): Map<string, string> {
  const out = new Map<string, string>();
  const files = readdirSync(DIR)
    .filter((f) => f.endsWith('.sql') && /^\d{14}_/.test(f))
    .sort();
  const re =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?"?(\w+)"?\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2/gi;
  for (const f of files) {
    const sql = readFileSync(resolve(DIR, f), 'utf8');
    for (const m of sql.matchAll(re)) out.set(m[1].toLowerCase(), m[3]);
  }
  return out;
}

const strip = (s: string) => s.replace(/--[^\n]*/g, ' ');

describe('an invite notifies the inviter only on join', () => {
  const MIG = readFileSync(resolve(DIR, SELF), 'utf8');
  const bodies = newestBodies();

  it('is one transaction', () => {
    expect(MIG.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(MIG.match(/^COMMIT;$/gm)).toHaveLength(1);
  });

  it('signup and phone verification no longer call the notifier', () => {
    for (const fn of ['fn_club_invite_claim', 'fn_club_invite_mark_verified']) {
      const body = bodies.get(fn);
      expect(body, fn).toBeTruthy();
      expect(strip(body!), fn).not.toContain('fn_club_invite_notify');
    }
  });

  it('the notifier refuses every type but the join', () => {
    const body = strip(bodies.get('fn_club_invite_notify') ?? '');
    expect(body).toMatch(
      /IF\s+p_type\s+IS\s+DISTINCT\s+FROM\s+'club_invite_joined'\s+THEN\s+RETURN;\s*END\s+IF;/
    );
    // The legacy entrypoint cannot bypass the authoritative event receipt.
    expect(body.indexOf("IS DISTINCT FROM 'club_invite_joined'")).toBeLessThan(
      body.indexOf('fn_club_invite_emit_joined(')
    );
    expect(body).not.toContain('INSERT INTO public.notifications');
  });

  it('no current function sends a signup or verified invite notice', () => {
    const offenders: string[] = [];
    for (const [fn, raw] of bodies) {
      // fn_notification_type_pref_key only maps a type to the switch that turns it
      // off (20261218015640); it reads type names and sends nothing.
      if (fn === 'fn_notification_type_pref_key') continue;
      const body = strip(raw);
      if (/'club_invite_(?:signup|verified)'/.test(body)) offenders.push(fn);
      if (
        /Created An Account From Your Invite|Verified Their Phone And Is Ready To Join/.test(body)
      ) {
        offenders.push(fn);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the join notice is still sent', () => {
    const body = strip(bodies.get('fn_redeem_club_invite_code') ?? '');
    expect(body).toMatch(/fn_club_invite_emit_joined\(\s*p_club_id,\s*p_user_id\s*\)/);
  });
});
