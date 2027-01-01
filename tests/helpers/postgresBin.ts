import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * THE ONE PLACE A TEST FINDS POSTGRESQL (2026-12-31).
 *
 * Tests each kept their own list of directories, and the lists stopped at 16 or 17. When the CI
 * runner moved to an image that ships 18, those tests found nothing, skipped or returned early,
 * and the job stayed green. So the versions are read from the machine, never listed, and in CI a
 * missing PostgreSQL is a failure: a proof that did not run is not a pass.
 */
const TOOLS = ['initdb', 'pg_ctl', 'psql', 'postgres'];
/** Production's major version is tried first, then the newest. */
const PRODUCTION_MAJOR = 17;

export interface PostgresBinOptions {
  /** False for a proof that starts its server as the caller: PostgreSQL refuses to run as root. */
  asRoot?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Where packaged versions live; a test of this helper points it elsewhere. */
  roots?: readonly { dir: string; version: RegExp }[];
  /** Unversioned directories, tried last. */
  plain?: readonly string[];
}

const ROOTS = [
  { dir: '/opt/homebrew/opt', version: /^postgresql@(\d+)$/ },
  { dir: '/usr/lib/postgresql', version: /^(\d+)$/ },
];
const PLAIN = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];

const complete = (bin: string) => TOOLS.every((tool) => existsSync(join(bin, tool)));

/** The directory with PostgreSQL's programs; null when there is none outside CI. */
export function postgresBin(options: PostgresBinOptions = {}): string | null {
  const { asRoot = true, env = process.env, roots = ROOTS, plain = PLAIN } = options;
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const packaged = roots
    .flatMap(({ dir, version }) =>
      (existsSync(dir) ? readdirSync(dir) : []).flatMap((name) => {
        const major = Number(version.exec(name)?.[1]);
        return major ? [{ major, bin: join(dir, name, 'bin') }] : [];
      })
    )
    .sort(
      (a, b) =>
        Number(b.major === PRODUCTION_MAJOR) - Number(a.major === PRODUCTION_MAJOR) ||
        b.major - a.major
    )
    .map(({ bin }) => bin);
  const found =
    !asRoot && isRoot
      ? undefined
      : [env.PG_BIN, ...packaged, ...plain].find((bin) => bin && complete(bin));
  if (found) return found;
  if (env.CI && env.CI !== 'false') {
    throw new Error(
      !asRoot && isRoot
        ? 'This PostgreSQL proof cannot run as root, and CI may not skip it'
        : 'PostgreSQL is missing on this CI runner, and its proofs may not be skipped'
    );
  }
  return null;
}
