import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// club_members.status says 'active', or 'approved' on older rows, for the same
// thing. On 2026-12-25 four functions asked for 'active' alone and left the
// older members out of notices, agent trees and club counts.
// The first scan looked for `cm.status = 'active'` and so missed the same check
// written bare or as COALESCE(status, 'active') = 'active'. A co owner stored as
// approved was refused by both admin checks because of it.
const FIX = '20261225194134_an_approved_member_is_a_member_everywhere.sql';
// Private tournaments and tables admit 'active' only, and the engine tests the
// same rule (aTournamentChannelNeedsTheLobbysReadRule). Change both or neither.
const PRIVATE_GAMES = [
  'is_club_member',
  'fn_ca_can_read_tournament_roster',
  'fn_ca_can_read_table_chat',
  'fn_ca_satellite_award_plan',
  'fn_ca_satellite_projected_plan',
];
// Written while the scan saw only one spelling (December 29 to January 1). The daily
// rewards pay Diamonds and the rest choose who hears an owner alert, so each is its own
// change. Nothing is added here: a new function accepts both words.
const STILL_ASK_FOR_ONE = [
  'daily_v1_status',
  'sp_daily_rewards_v1',
  'sp_reward_events_v1',
  'reward_ordinal',
  'reward_brief_from_club',
  'reward_club_took_part',
  'reward_club_goal',
  'reward_reminder_done',
  'reward_funnel',
  'fn_bankroll_challenge_entry',
  'fn_duplicate_movement_guard_lookup',
  'ca_owner_settlement_blocked_subject',
  'ca_club_is_the_owners',
  'ca_owner_alert_subject',
  'ca_owner_alert_trial_watch',
  'fn_ca_alert_route_drill',
  'fn_ca_a_real_alert_reaches_the_owner',
  'fn_ca_signup_promo_claim_identity',
];
const oneWord = (column: string) =>
  new RegExp(
    `(?<![\\w.])(?:COALESCE\\(\\s*)?${column}(?:::text)?(?:\\s*,\\s*'active'\\s*\\))?\\s*=\\s*'(?:active|approved)'`,
    'i'
  );

/** The functions in `sql` that ask club_members for one of the two words. */
function asksForOneWord(sql: string): string[] {
  const found: string[] = [];
  const code = sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, name, , body] of code.matchAll(
    /FUNCTION\s+(?:\w+\.)?(\w+)\s*\([\s\S]*?\bAS\s+(\$\w*\$)([\s\S]*?)\2/gi
  )) {
    for (const from of body.matchAll(
      /\b(?:FROM|JOIN)\s+(?:public\.)?club_members(?:\s+(?:AS\s+)?(?!WHERE\b|ON\b|JOIN\b|USING\b)(\w+))?/gi
    )) {
      // To the end of this query: its closing bracket, or the statement's end.
      let depth = 0;
      let end = from.index!;
      for (; end < body.length && depth >= 0 && body[end] !== ';'; end++) {
        if (body[end] === '(') depth++;
        else if (body[end] === ')') depth--;
      }
      const query = body.slice(from.index!, end);
      const alias = from[1];
      if (oneWord(alias ? `${alias}\\.status` : 'status').test(query)) found.push(name);
    }
  }
  return [...new Set(found)];
}

describe('an approved member is a member', () => {
  it('sees every way the check has been written, and only on club_members', () => {
    const fn = (where: string) =>
      `CREATE FUNCTION public.f(a uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT EXISTS (${where}) $$;`;
    for (const bad of [
      "SELECT 1 FROM public.club_members cm WHERE cm.status = 'active'",
      "SELECT 1 FROM club_members WHERE club_id = a AND status = 'active'",
      "SELECT 1 FROM club_members m WHERE COALESCE(m.status, 'active') = 'active'",
      "SELECT 1 FROM public.club_members WHERE COALESCE(status,'active')='approved'",
    ])
      expect(asksForOneWord(fn(bad)), bad).toEqual(['f']);
    for (const good of [
      "SELECT 1 FROM club_members m WHERE m.status IN ('active','approved')",
      "SELECT 1 FROM club_members m WHERE m.membership_lifecycle_status = 'active'",
      "SELECT 1 FROM club_members m JOIN agents a ON a.user_id = m.user_id AND a.status = 'active'",
      "SELECT 1 FROM agents WHERE status = 'active'",
    ])
      expect(asksForOneWord(fn(good)), good).toEqual([]);
  });

  it('no later function asks club_members for one of the two words', () => {
    const later = readdirSync('supabase/migrations').filter(
      (name) => /^\d{14}_.*\.sql$/.test(name) && name > FIX
    );
    const asks = later.flatMap((file) =>
      asksForOneWord(readFileSync(`supabase/migrations/${file}`, 'utf8'))
        .filter((name) => ![...PRIVATE_GAMES, ...STILL_ASK_FOR_ONE].includes(name))
        .map((name) => `${file}: ${name}`)
    );
    expect(asks).toEqual([]);
  });

  it('no screen or server file asks club_members for one of the two words', () => {
    const files = execFileSync('git', ['ls-files', 'src', 'server/src', 'supabase/functions'], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\./.test(file));
    const asks = files.filter((file) =>
      [
        ...readFileSync(file, 'utf8').matchAll(
          /from\(\s*(['"`])club_members\1\s*\)((?:(?!;|\.from\()[\s\S]){0,900})/g
        ),
      ].some((match) => /\.eq\(\s*(['"`])status\1\s*,\s*(['"`])(active|approved)\2/.test(match[2]))
    );
    expect(asks).toEqual([]);
  });
});
