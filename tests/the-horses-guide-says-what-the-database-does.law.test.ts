import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { horsesGuide } from '../src/lib/horsesGuide';

/**
 * An owner decides on Horses with the club's own chips by reading the guide in Club Settings. Each test reads the newest
 * definition of the function that decides, so a rule that changes there and not in the guide fails here.
 */
const DIR = resolve(__dirname, '../supabase/migrations');
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .reverse();

function newest(name: string): string {
  const head = new RegExp(
    `CREATE (?:OR REPLACE )?FUNCTION ${name.replace('.', '\\.')}\\s*\\([\\s\\S]*?AS (\\$\\w*\\$)([\\s\\S]*?)\\1`,
    'i'
  );
  for (const file of files) {
    const sql = readFileSync(resolve(DIR, file), 'utf8');
    if (!sql.includes(name)) continue;
    const body = head.exec(sql)?.[2];
    if (body) return body.replace(/\s+/g, ' ');
  }
  throw new Error(`no migration defines ${name}`);
}
const said = (limitDays: number | null = 7) =>
  horsesGuide(limitDays)
    .flatMap((part) => part.lines)
    .join('\n');

describe('the guide to Horses', () => {
  it('names the blinds they play', () => {
    const body = newest('public.fn_horse_cash_game_allowed').replace(/\s/g, '');
    expect(body).toMatch(/IN\('flh','flo8'\)THENcoalesce\(p_bb>0ANDp_bb<=10ANDp_sb>=0ANDp_sb<=5,/);
    expect(body).toMatch(
      /IN\('nlh','plo','plo4','plo5','plo6'\)THENcoalesce\(p_bb>0ANDp_bb<=2ANDp_sb>=0ANDp_sb<=1,/
    );
    expect(body).toMatch(/ELSEcoalesce\(p_bb>0ANDp_bb<=1ANDp_sb>=0ANDp_sb<=0\.5,/);
    expect(said()).toContain(
      "Blinds Up To 1/2 In Hold'em And Omaha, 5/10 In Fixed Limit, And 0.50/1 In Every Other Game, Omaha Hi-Lo Included."
    );
  });

  it('names where they never play, when they come and what they bring', () => {
    const arrive = newest('public.fn_club_horses_arrive');
    for (const rule of [
      'tb.tournament_id IS NULL',
      'NOT coalesce(tb.is_spins, false)',
      'NOT coalesce(tb.is_private, false)',
      'NOT coalesce(tb.buy_in_authorization, false)',
      'NOT coalesce(g.lightning_enabled, false)',
      'v_people.active = 0',
      'secs => 40 +',
      '% 51',
      'secs => 120 +',
      '% 121',
      'nullif(t.max_buy_in, 0)',
      'v_waiting > 0',
    ])
      expect(arrive).toContain(rule);
    expect(said()).toContain('Private Tables Or Tables Where You Approve Buy-Ins');
    expect(said()).toContain('A Minute Or Two After Somebody Sits Down');
    expect(said()).toContain('Always The Most The Table Allows');
    expect(newest('smarter_private.club_horses_follow_people')).toContain('club_horses_send_home');
  });

  it('describes the limits and what off does', () => {
    expect(newest('public.fn_club_horses_set')).toContain('NOT BETWEEN 1 AND 12');
    expect(said()).toContain('From 1 To 12');
    expect(newest('smarter_private.club_horses_stop')).toContain('club_horses_send_home');
    expect(newest('smarter_private.club_horses_stop_on_application')).toContain(
      'club_horses_stop('
    );
    expect(said()).toContain('Asking To Join A Union Turns Them Off Too.');
  });

  it('tells the rule the database answered with, never the other one', () => {
    expect(said(7)).toContain('Lost In The Last 7 Days. Turning Them Off And On Does Not Start It');
    expect(said(7)).not.toContain('Since You Turned Them On');
    expect(said(null)).toContain('Turning Them Off And On Starts That Count Over');
    expect(said(null)).not.toContain('Days');
  });

  it('calls them Horses, in the words every page uses', () => {
    expect(said()).not.toMatch(/\bbots?\b|\bAI\b|[$\u2014]/i);
    for (const word of said().split(/\s+/)) expect(word).not.toMatch(/^[a-z]/);
  });
});
