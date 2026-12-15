/**
 * LAW: POSTGREST-EMBEDDED VIEWS STAY SINGLE-BASE-RELATION (2026-12-15).
 *
 * On 2026-12-15, migration 20261215034900 rewrote `public.tournament_players_public`
 * using a top-level `UNION ALL`. Postgres accepted the DDL and `plpgsql_check`
 * passed, but PostgREST cannot infer foreign-key relationships through a top-level
 * `UNION` / `UNION ALL` view. Every Tournament Details and Freeroll page in
 * production immediately failed with:
 *   PGRST200: Could not find a relationship between 'tournament_players_public'
 *   and 'profiles' in the schema cache.
 *
 * This law inspects the latest migration defining `public.tournament_players_public`
 * and guarantees it stays a single-base-relation view (no top-level UNION /
 * UNION ALL) with `security_invoker = false` and `SELECT` granted to
 * `authenticated`, so PostgREST always preserves `fk_tournament_players_user_id_profiles`.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATIONS_DIR = resolve(process.cwd(), 'supabase/migrations');

function stripSqlComments(sql: string): string {
  return sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');
}

function findLatestViewDefinition(viewName: string): { file: string; body: string } | null {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const viewRe = new RegExp(
    `CREATE\\s+OR\\s+REPLACE\\s+VIEW\\s+(?:public\\.)?${viewName}\\b([\\s\\S]*?);`,
    'i'
  );
  let latest: { file: string; body: string } | null = null;
  for (const file of files) {
    const raw = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8');
    const clean = stripSqlComments(raw);
    const match = clean.match(viewRe);
    if (match) {
      latest = { file, body: match[0] };
    }
  }
  return latest;
}

describe('PostgREST-embedded views stay single-base-relation', () => {
  it('keeps public.tournament_players_public free of UNION / UNION ALL so profiles!user_id embeds stay live', () => {
    const latest = findLatestViewDefinition('tournament_players_public');
    expect(latest, 'Expected a migration defining public.tournament_players_public').not.toBeNull();
    expect(
      latest!.body,
      `Latest definition in ${latest!.file} must not use UNION / UNION ALL`
    ).not.toMatch(/\bUNION\b/i);
    expect(
      latest!.body,
      `Latest definition in ${latest!.file} must select from public.tournament_players`
    ).toMatch(/\bFROM\s+(?:public\.)?tournament_players\b/i);
    expect(latest!.body).toMatch(/security_invoker\s*=\s*false/i);

    const fullFile = stripSqlComments(readFileSync(resolve(MIGRATIONS_DIR, latest!.file), 'utf8'));
    expect(fullFile).toMatch(
      /GRANT\s+SELECT\s+ON\s+(?:TABLE\s+)?(?:public\.)?tournament_players_public\s+TO\s+[^;]*\bauthenticated\b/i
    );
  });
});
