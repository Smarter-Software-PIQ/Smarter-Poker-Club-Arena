/**
 * LAW: THE RELEASE REQUEST INVENTORY ONLY READS (2026-12-10).
 * The 07:00 CST cycle of 2026-12-10 died in refuse_foreign_floor_owner ("foreign
 * runtime ownership is unreadable") and no read-only route could list the host's
 * release request records. inspect-engine-release-requests.yml now can; it must
 * never write, move, delete or restart anything on the engine host, and it must
 * classify records exactly as newer_release_in_flight("any") does.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const ROOT = resolve(__dirname, '..');
const SCRIPT = readFileSync(
  resolve(ROOT, 'scripts/ops/inspect-engine-release-requests.py'),
  'utf8'
);
const WORKFLOW = readFileSync(
  resolve(ROOT, '.github/workflows/inspect-engine-release-requests.yml'),
  'utf8'
);
const TRANSACTION = readFileSync(
  resolve(ROOT, 'server/scripts/engine-release-transaction.sh'),
  'utf8'
);

describe('the release request inventory only reads', () => {
  it('has no write, move, delete, kill or restart call', () => {
    const code = SCRIPT.replace(/"""[\s\S]*?"""/g, '').replace(/#.*$/gm, '');
    for (const banned of [
      /open\([^)]*['"][wax+]/,
      /os\.(remove|unlink|rename|replace|rmdir|makedirs|mkdir|chmod|chown|kill|link|symlink|truncate)\b/,
      /shutil\./,
      /'(start|stop|restart|kill|reset-failed|daemon-reload|enable|disable)'/,
    ])
      expect(code).not.toMatch(banned);
    expect(code).toContain("'systemctl', 'show'");
  });

  it('runs only by hand from main, with no schedule', () => {
    const doc = parse(WORKFLOW);
    expect(Object.keys(doc.on)).toEqual(['workflow_dispatch']);
    expect(doc.permissions).toEqual({ contents: 'read' });
    expect(doc.jobs.inspect.if).toContain("github.ref == format('refs/heads/{0}'");
    expect(WORKFLOW).toContain('"python3 -"');
    expect(WORKFLOW).toContain('< scripts/ops/inspect-engine-release-requests.py');
  });

  it('classifies with the same states the transaction treats as known', () => {
    const fn = TRANSACTION.match(/newer_release_in_flight\(\) \{[\s\S]*?\n\}/)![0];
    expect(fn).toContain('case "$state" in active|activating|reloading) ;;');
    expect(fn).toContain('deactivating)');
    expect(fn).toContain('inactive|failed) continue ;;');
    expect(fn).toContain('[ "$sub" != auto-restart ] || continue');
    expect(SCRIPT).toContain(
      "KNOWN = {'active', 'activating', 'reloading', 'deactivating', 'inactive', 'failed'}"
    );
  });
});
