/**
 * LAW - THE MAIN RULESET FILE NEVER DROPS A LIVE CHECK (2026-12-18).
 *
 * Live ruleset 21163380 ("main protection") required 13 checks on 2026-12-18
 * (read 6:40 PM CST); scripts/ci/apply-main-ruleset.mjs listed 10. "Promo
 * play-through lock ledger and fee meter", "Incident class proofs" and
 * "Migration merge window" had been added live by hand, so one
 * `--stage=2` would have removed them from main's gate without a word. The
 * file now lists all 13 (Dan's 6:21 PM go-ahead added "Ordinary migrations
 * apply, probe and prove on production's schema" live at about 6:25 PM and
 * #13689 put it here), and the script refuses an update that would drop a
 * live check it does not list unless each one is named with --allow-drop.
 * A check added live from now on must be added here in the same change.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REQUIRED_CHECKS, droppedChecks } from '../scripts/ci/apply-main-ruleset.mjs';

const SRC = readFileSync(join(__dirname, '..', 'scripts/ci/apply-main-ruleset.mjs'), 'utf8');

/** Live ruleset 21163380, read 2026-12-18 6:40 PM CST, in its order. */
const LIVE_20261218 = [
  { context: 'TypeScript Check' },
  { context: 'Client Unit Tests (vitest)' },
  { context: 'Server Engine (typecheck + tests)' },
  { context: 'Production Build' },
  { context: 'CSS Beat E2E (multi-table + animations)' },
  { context: 'Money trigger declaration authority', integration_id: 4962039 },
  { context: 'Weekly refusal receipt cover', integration_id: 15368 },
  { context: "Window migrations install against production's schema", integration_id: 15368 },
  { context: "Production's DDL guards pass before merge", integration_id: 15368 },
  { context: 'Promo play-through lock ledger and fee meter' },
  { context: 'Incident class proofs', integration_id: 15368 },
  { context: 'Migration merge window' },
  {
    context: "Ordinary migrations apply, probe and prove on production's schema",
    integration_id: 15368,
  },
];
/** Read again 2026-12-31: the same 13. "Laws pass on the merge with current main" was
 *  written here as live on 2026-12-22 and never was (#13972). */
const LIVE = LIVE_20261218;

describe('the main ruleset file', () => {
  it('lists every check the live ruleset required, with the same integration', () => {
    expect(droppedChecks(LIVE, REQUIRED_CHECKS)).toEqual([]);
    expect(REQUIRED_CHECKS).toEqual(LIVE);
  });

  it('finds a live check the file would drop, by context and integration', () => {
    const wanted = [{ context: 'A' }, { context: 'B', integration_id: 1 }];
    expect(
      droppedChecks(
        [{ context: 'A' }, { context: 'B', integration_id: 2 }, { context: 'C' }],
        wanted
      )
    ).toEqual([{ context: 'B', integration_id: 2 }, { context: 'C' }]);
  });

  it('refuses an update that drops a live check unless it is named', () => {
    expect(SRC).toContain("args.filter((a) => a.startsWith('--allow-drop='))");
    expect(SRC).toContain(
      'REFUSED: this update would remove live required checks this file does not list'
    );
    expect(SRC.indexOf('droppedChecks(liveChecks')).toBeLessThan(SRC.indexOf("method: 'PUT'"));
  });

  it('importing the file sends nothing', () => {
    expect(SRC).toContain(
      'if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {'
    );
  });
});
