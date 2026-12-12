/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  THE DISCARDED-ERROR-READ RATCHET (2026-08-29, round 10)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `const { data } = await supabase...` without the error bound is the single
 * most repeated bug shape in this codebase's history: PostgREST RESOLVES with
 * `{ error }` rather than throwing, so a failed query is indistinguishable
 * from an empty result and the code answers a question it could not answer.
 * Rounds 7, 8 and 9 of the 2026-08 sweep closed FIFTY-TWO of these across
 * the tournament and table surfaces - among them a path that could cancel a
 * healthy tournament off a timeout, a money-path fork decided by a guess,
 * and duplicate money-action gates that failed open.
 *
 * This test is the ratchet that stops the shape returning. It counts the
 * pattern per file across all of src/ and compares against the baseline
 * frozen below:
 *
 *   - a file OVER its baseline fails - bind the error and act on it
 *     (report at minimum; fail closed on money paths);
 *   - a file NOT IN the baseline with any occurrence fails - new code binds
 *     its errors from day one;
 *   - a file UNDER its baseline still passes, but tighten the number here
 *     in the same commit so the ratchet only ever turns one way.
 *
 * The audited surfaces (TournamentService, TableService, TablePage,
 * ClubHomePage) are pinned at ZERO and must stay there.
 *
 * The remaining baseline entries are inherited debt, not endorsement - 275
 * occurrences existed when this was frozen. Shrink them as files get
 * touched.
 */

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SRC_ROOT = join(__dirname, '..', '..', 'src');

// Matches grep -E "const \{ (data|count)(: [A-Za-z_]+)? \} = await supabase"
const PATTERN = /const \{ (?:data|count)(?:: [A-Za-z_]+)? \} = await supabase/g;

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
};

const countsByFile = (): Map<string, number> => {
  const map = new Map<string, number>();
  for (const file of walk(SRC_ROOT)) {
    const n = (readFileSync(file, 'utf8').match(PATTERN) || []).length;
    if (n > 0) {
      const rel = 'src' + file.slice(SRC_ROOT.length).replace(/\\/g, '/');
      map.set(rel, n);
    }
  }
  return map;
};

/**
 * Wave O (2026-12-12): all 262 inherited baseline occurrences across src/ are
 * now cleared to ZERO. Every Supabase read in src/ must bind and handle its
 * error from day one.
 */
const BASELINE = new Map<string, number>([]);

/** The 2026-08 sweep left these at zero. They stay there. */
const AUDITED_ZERO = [
  // 2026-09-04, phase 4: the profiles read now throws on error.
  'src/components/admin/ClubMemberManagement.tsx',
  // 2026-09-04, phase 6: the page makes ONE gated RPC call and binds its
  // error; the reads that used to discard one (rake, rakeback, invoices) are
  // gone with the browser aggregation they fed.
  'src/pages/ClubFinancialsPage.tsx',
  // 2026-09-05, phase 7: the auto-settlement read no longer swallows its
  // failure ("non-critical: default to false" drew the switch OFF for a club
  // whose setting was ON), and the write asks for the row it changed.
  'src/pages/SettlementPage.tsx',
  'src/services/TournamentService.ts',
  'src/services/TableService.ts',
  'src/pages/TablePage.tsx',
  'src/pages/ClubHomePage.tsx',
  // 2026-09-23, 1 -> 0: the satellite-target read binds its error, reports
  // it, and says the targets could not load instead of "No Upcoming
  // Tournaments". Moved out of the baseline so the file is held at zero.
  'src/components/club/CreateTournamentModal.tsx',
];

describe('discarded-error-read ratchet', () => {
  const current = countsByFile();

  it('the Club Data promise reader keeps its resolved Supabase error bound', () => {
    const clubData = readFileSync(join(SRC_ROOT, 'pages', 'club', 'ClubDataPage.tsx'), 'utf8');
    const dataOnlyThen = /\.then\(\s*\(\{\s*data(?:\s*:\s*[A-Za-z_$][\w$]*)?\s*\}\)/g;

    expect(
      clubData.match(dataOnlyThen) ?? [],
      'ClubDataPage may not turn a resolved Supabase failure into an empty club name'
    ).toEqual([]);
  });

  it('the audited surfaces stay at zero', () => {
    for (const file of AUDITED_ZERO) {
      expect(current.get(file) ?? 0, `${file} regained a discarded-error read`).toBe(0);
    }
  });

  it('no file exceeds its frozen baseline, and new files start clean', () => {
    const violations: string[] = [];
    for (const [file, n] of current) {
      const allowed = BASELINE.get(file) ?? 0;
      if (n > allowed) {
        violations.push(
          `${file}: ${n} discarded-error read(s), baseline ${allowed}. ` +
            `Bind the error (const { data, error } = ...) and act on it - ` +
            `report at minimum, fail closed on money paths.`
        );
      }
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });

  it('the inherited baseline allowlist is completely empty (zero debt remaining)', () => {
    expect(BASELINE.size).toBe(0);
    expect([...current.entries()]).toEqual([]);
  });

  it('a shrunk file tightens its baseline in the same commit', () => {
    // Advisory pin: when a file drops below its baseline, this fails so the
    // number above gets lowered - the ratchet only ever turns one way.
    const stale: string[] = [];
    for (const [file, allowed] of BASELINE) {
      const n = current.get(file) ?? 0;
      if (n < allowed) {
        stale.push(`${file}: now ${n}, baseline says ${allowed} - lower the baseline entry.`);
      }
    }
    expect(stale, stale.join('\n')).toEqual([]);
  });
});
