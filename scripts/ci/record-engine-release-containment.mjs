/**
 * Record which earlier failed engine release attempts a shipped release
 * contains (2026-12-11).
 *
 * The daily digest counts an unshipped attempt as "did not ship" unless the
 * database can see that its changes went out. On 2026-12-10 attempt c7967faa
 * failed at stage observe and release 002233c5, which contains it, shipped
 * four hours later; the digest still raised deploy_failed (alert 455398).
 * The database has no git ancestry, so this step supplies it: for a shipped
 * release it asks the database for unshipped attempt targets of the last 48 h,
 * proves each with `git merge-base --is-ancestor <attempt> <target>`, and
 * records the proven ones through public.fn_ca_record_engine_deploy_containment
 * (migration 20261211142313), which re-checks every SHA against the receipts.
 *
 * Best effort and bounded: it never fails a release. A SHA git cannot prove
 * (missing, beyond the fetched history) is simply not recorded.
 */
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const SHA_RE = /^[0-9a-f]{40}$/;

/** Candidates the target is proved to contain; isAncestor(a, t) must be exact. */
export function containedShas(candidates, target, isAncestor) {
  if (!SHA_RE.test(String(target))) return [];
  const out = new Set();
  for (const sha of candidates || []) {
    if (!SHA_RE.test(String(sha)) || sha === target) continue;
    let proved = false;
    try {
      proved = isAncestor(sha, target) === true;
    } catch {
      proved = false;
    }
    if (proved) out.add(sha);
  }
  return [...out].sort();
}

/** `git merge-base --is-ancestor` as a strict boolean: exit 0 yes, 1 no, else unknown (throws). */
export function gitIsAncestor(cwd = process.cwd()) {
  return (ancestor, descendant) => {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
        cwd,
        stdio: 'ignore',
        timeout: 10_000,
      });
      return true;
    } catch (error) {
      if (error && error.status === 1) return false;
      throw error;
    }
  };
}

/**
 * History of the last four days of main, which covers every candidate; blobless on
 * a runner. A complete clone gets neither flag: --shallow-since would make the whole
 * clone, every worktree of it, shallow, and --filter would make it a partial clone,
 * which git records in its shared config (2026-12-31).
 */
export function fetchMainHistory(target, cwd = process.cwd()) {
  const options = { cwd, timeout: 60_000 };
  const shallow =
    execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
      ...options,
      encoding: 'utf8',
    }).trim() === 'true';
  const since = new Date(Date.now() - 4 * 86_400_000).toISOString();
  const cut = shallow ? ['--filter=blob:none', `--shallow-since=${since}`] : [];
  execFileSync('git', ['fetch', '--no-tags', '--quiet', ...cut, 'origin', 'main', target], {
    ...options,
    stdio: 'ignore',
  });
}

function note(message) {
  console.log(`::notice title=Release containment::${message}`);
}

async function main() {
  const url = process.env.DATABASE_URL;
  const target = (process.env.TARGET_SHA || '').trim().toLowerCase();
  if (process.env.SHIPPED !== 'true') return note('release did not ship; nothing to record');
  if (!url || !SHA_RE.test(target)) return note('no database or full target sha; nothing recorded');
  let Client;
  try {
    ({ Client } = await import('pg'));
  } catch {
    return note('the pg module is unavailable on this runner; nothing recorded');
  }
  const client = new Client({
    connectionString: url,
    connectionTimeoutMillis: 15000,
    statement_timeout: 15000,
  });
  try {
    await client.connect();
    const { rows } = await client.query(
      `SELECT DISTINCT target_sha FROM public.ca_engine_deploy_attempts
        WHERE NOT shipped AND at >= now() - interval '48 hours'
          AND target_sha ~ '^[0-9a-f]{40}$' AND target_sha <> $1`,
      [target]
    );
    const candidates = rows.map((row) => row.target_sha);
    if (!candidates.length) return note('no unshipped attempt in the last 48 h');
    try {
      fetchMainHistory(target);
    } catch {
      note('history fetch failed; proving against the history already present');
    }
    const contained = containedShas(candidates, target, gitIsAncestor());
    if (!contained.length)
      return note(
        `${target.slice(0, 8)} contains none of ${candidates.length} unshipped attempt(s)`
      );
    const result = await client.query(
      'SELECT public.fn_ca_record_engine_deploy_containment($1, $2::text[]) AS id',
      [target, contained]
    );
    note(
      `receipt ${result.rows[0]?.id} of ${target.slice(0, 8)} contains ${contained.map((s) => s.slice(0, 8)).join(', ')}`
    );
  } catch (error) {
    note(`not recorded: ${String(error?.message || error).slice(0, 200)}`);
  } finally {
    await client.end().catch(() => {});
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  await main();
  process.exit(0);
}
