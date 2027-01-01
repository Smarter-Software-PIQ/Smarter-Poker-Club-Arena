/**
 * LAW: AN OWNER WHOSE CLUB IS EMPTY IS TOLD ONCE, AND NEVER IF HE SAID NO (2027-01-01).
 *
 * The behaviour runs on real PostgreSQL in tests/unit/anEmptyClubIsNudgedOnce.pg.test.ts.
 * This holds what a later edit could quietly undo: one receipt a club, written beside
 * the notice; the hours; the seven-day limit; and a bell switch and link for the kind.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveNotificationMuteTarget } from '../src/lib/notificationTypeMute';
import {
  categoriseNotification,
  formatNotificationDisplayText,
  stripClubArenaBasePrefix,
} from '../src/lib/notificationDisplay';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const FILES = readdirSync(DIR).sort();
/** The newest definition of a function, whichever migration holds it. */
const newest = (name: string) => {
  const shape = new RegExp(
    `CREATE OR REPLACE FUNCTION ${name.replace('.', '\\.')}\\([\\s\\S]*?\\$function\\$;`
  );
  const file = FILES.filter((f) => f >= '20270101163044')
    .filter((f) => shape.test(readFileSync(resolve(DIR, f), 'utf8')))
    .at(-1)!;
  return shape.exec(readFileSync(resolve(DIR, file), 'utf8'))![0];
};
const tick = newest('smarter_private.empty_club_nudge_tick');
const due = newest('smarter_private.empty_clubs_due');

describe('the empty club nudge', () => {
  it('writes its receipt before the notice, one a club, in the same run', () => {
    const table = readFileSync(
      resolve(DIR, FILES.find((f) => f.startsWith('20270101163046'))!),
      'utf8'
    );
    expect(table).toMatch(/empty_club_nudges \(\s*club_id uuid PRIMARY KEY,/);
    const receipt = tick.indexOf('INSERT INTO smarter_private.empty_club_nudges');
    expect(receipt).toBeGreaterThan(-1);
    expect(tick.slice(receipt)).toMatch(
      /ON CONFLICT \(club_id\) DO NOTHING;\s+CONTINUE WHEN NOT FOUND;[\s\S]*INSERT INTO public\.notifications/
    );
    expect(tick.match(/INSERT INTO public\.notifications/g)).toHaveLength(1);
    for (const file of FILES.filter((f) => f > '20270101163046'))
      expect(readFileSync(resolve(DIR, file), 'utf8'), file).not.toMatch(
        /(DELETE FROM|TRUNCATE|DROP TABLE)[^;]*empty_club_nudges/
      );
  });

  it('keeps to Chicago daytime, and to clubs one to seven days old', () => {
    expect(tick).toContain("AT TIME ZONE 'America/Chicago'");
    expect(tick).toContain('IF v_hour < 10 OR v_hour >= 20 THEN');
    expect(due).toContain("c.created_at <= p_at - interval '1 day'");
    expect(due).toContain('c.created_at > p_at - smarter_private.abandoned_club_age()');
  });

  it('names the day the closing rule gives, and nobody types the age twice', () => {
    const closes = newest('smarter_private.abandoned_club_closes_on');
    const rule = newest('smarter_private.abandoned_club_reason_at');
    const run = newest('smarter_private.close_abandoned_clubs_tick');
    const age = /SELECT interval '(\d+) days'/.exec(
      newest('smarter_private.abandoned_club_age')
    )![1];
    for (const reader of [closes, rule, run, due]) {
      expect(reader).toContain('smarter_private.abandoned_club_age()');
      expect(reader).not.toMatch(/interval '\d+ days'/);
    }
    // The words an owner reads when it has closed say the same number.
    for (const words of [rule, run])
      for (const [, days] of words.matchAll(/Within (\d+) Days/g)) expect(days).toBe(age);
    expect(closes).toContain('smarter_private.abandoned_club_reason_at(c.id, a.at) IS NOT NULL');
    expect(tick).toMatch(
      /COALESCE\('A Club Nobody Joins Closes On '\s+\|\| to_char\(smarter_private\.abandoned_club_closes_on\(c\.club_id\)/
    );
    expect(tick).not.toMatch(/\d+ Days/);
    // The last closing run of a day, as the schedule has it.
    const roster = readFileSync(resolve(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8');
    const [, last, hour] = /^close-abandoned-clubs\t\d+-(\d+)\/10 \d+-(\d+) \* \* \*$/m.exec(
      roster
    )!;
    expect(closes).toContain(`> time '${hour}:${last}' THEN 1`);
  });

  it('asks for the same switch the bell shows', () => {
    expect(due).toContain("fn_notification_type_pref_key('club_empty_nudge')");
    expect(due).toContain('NOT smarter_private.ca_is_test_club(c.id)');
    expect(newest('public.fn_notification_type_pref_key')).toContain(
      "('club_empty_nudge', 'club_announcement'),"
    );
    expect(resolveNotificationMuteTarget({ type: 'club_empty_nudge' })?.key).toBe(
      'club_announcement'
    );
    expect(newest('smarter_private.notification_audience')).toContain("'club_empty_nudge'");
  });

  it('opens a page this app has, with the invite up', () => {
    const app = readFileSync(resolve(ROOT, 'src/App.tsx'), 'utf8');
    expect(tick).toContain("WHEN c.unnamed THEN '/settings' ELSE '?invite=1' END");
    expect(stripClubArenaBasePrefix('/hub/club-arena/clubs/x?invite=1')).toBe('/clubs/x?invite=1');
    expect(app).toContain('path="clubs/:clubId/settings"');
    expect(readFileSync(resolve(ROOT, 'src/pages/ClubHomePage.tsx'), 'utf8')).toContain(
      "searchParams.get('invite') !== '1'"
    );
    expect(categoriseNotification('club_empty_nudge').glyph).toBe('megaphone');
    const words = 'Anyone Who Opens It Can Join: https://smarter.poker/i/ABCD234';
    expect(formatNotificationDisplayText(words, 'club_empty_nudge')).toBe(words);
  });
});
