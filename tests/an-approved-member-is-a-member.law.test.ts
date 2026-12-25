import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// club_members.status says 'active', or 'approved' on older rows, for the same
// thing. On 2026-12-25 four functions asked for 'active' alone and left the
// older members out of notices, agent trees and club counts.
const FIX = '20261225194134_an_approved_member_is_a_member_everywhere.sql';
const NAMES = [
  'ca_club_my_downline',
  'fn_bbj_notify_thresholds',
  'fn_refresh_club_activity_counts',
  'mtt_branding_policy',
];
const ONE_WORD = /\b(?:cm|m|child|club_members)\.status\s*=\s*'(?:active|approved)'/;

describe('an approved member is a member', () => {
  it('no later body of the four functions goes back to one word', () => {
    const later = readdirSync('supabase/migrations').filter(
      (name) => /^\d{14}_.*\.sql$/.test(name) && name > FIX
    );
    for (const file of later) {
      const sql = readFileSync(`supabase/migrations/${file}`, 'utf8');
      for (const name of NAMES) {
        const body = new RegExp(
          `FUNCTION\\s+(?:public\\.)?${name}\\s*\\([\\s\\S]*?\\bAS\\s+(\\$\\w*\\$)([\\s\\S]*?)\\1`,
          'i'
        ).exec(sql)?.[2];
        if (body) expect(ONE_WORD.test(body), `${file}: ${name}`).toBe(false);
      }
    }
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
