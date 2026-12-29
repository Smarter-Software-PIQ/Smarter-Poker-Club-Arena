import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Finds the newest SQL migration matching `pattern` by scanning newest-first
 * with early exit, avoiding reading 8,300+ historical files on cold disk.
 */
export function latestMigrationMatching(
  pattern: RegExp,
  root: string = process.cwd()
): { file: string; sql: string } {
  const migrationsDir = join(root, 'supabase/migrations');
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .reverse();
  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    if (pattern.test(sql)) {
      return { file, sql };
    }
  }
  throw new Error(`No migration matched ${pattern}`);
}
