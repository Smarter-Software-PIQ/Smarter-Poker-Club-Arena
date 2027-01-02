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
const said = (limitDays: number | null = 7, events = false) =>
  horsesGuide(limitDays, events)
    .flatMap((part) => part.lines)
    .join('\n');

const EVENTS = 'FUNCTION smarter_private.club_horse_events(';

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

  it('says tournaments are never theirs, or how they come to them, by what this club may have', () => {
    expect(said(7, false)).toContain('Never In Tournaments, Sit & Gos, Spins');
    expect(said(7, false)).not.toContain('Second Switch');
    const events = said(7, true);
    expect(events).not.toMatch(/Never In Tournaments|Only At A Cash Table/);
    expect(events).toContain('Fill A Sit & Go, Heads Up Or Spin A Person Has Entered');
    expect(events).toContain('One That Has Started Is Played To Its End.');
  });

  /* The events rules arrive with their own migration. From the commit that adds it, the guide is held to it. */
  it.runIf(files.some((f) => readFileSync(resolve(DIR, f), 'utf8').includes(EVENTS)))(
    'the events a Horse may enter are the ones the guide names',
    () => {
      const events = newest('smarter_private.club_horse_events');
      for (const rule of [
        'e.satellite_target_id IS NULL',
        'NOT coalesce(e.is_multi_day, false)',
        'NOT coalesce(e.free_buy, false)',
        'NOT coalesce(e.is_private, false)',
        "IN ('sng-v1', 'spin-v1')",
        'coalesce(e.min_players, 3)',
        'q.first_at IS NOT NULL',
      ])
        expect(events).toContain(rule);
      expect(newest('smarter_private.club_horses_stop')).toContain('club_horses_leave_events');
    }
  );

  it('calls them Horses, in the words every page uses', () => {
    expect(said()).not.toMatch(/\bbots?\b|\bAI\b|[$\u2014]/i);
    for (const word of said().split(/\s+/)) expect(word).not.toMatch(/^[a-z]/);
    for (const word of said(7, true).split(/\s+/)) expect(word).not.toMatch(/^[a-z]/);
  });
});
