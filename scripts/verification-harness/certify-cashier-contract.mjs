#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { Client } = pg;
const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_HOST = 'aws-0-us-west-2.pooler.supabase.com';
const DEFAULT_USER = 'postgres.kuklfnapbkmacvwxktbh';

const CONTRACT = 'scripts/verification-harness/cashier-release-contract.sql';

/**
 * THE DATABASE IS JUDGED BY MAIN'S CONTRACT, NOT BY THE APP'S (2027-01-02). The
 * check after a publish stands on the commit that was published. Migrations are
 * installed from main while it runs, and each names its new functions in the
 * contract of its own commit, which that older commit cannot have: three runs that
 * day called a correct database "cashier function drift" (53301341121,
 * 53289261443, 53282180934). CASHIER_CONTRACT_REF says which commit to read, and
 * one that cannot be read is an error, never the older copy.
 */
export function contractSource(
  ref = process.env.CASHIER_CONTRACT_REF,
  git = (...args) =>
    execFileSync('git', args, {
      cwd: HERE,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
      timeout: 120_000,
    })
) {
  if (!ref) return readFileSync(resolve(HERE, 'cashier-release-contract.sql'), 'utf8');
  const branch = /^origin\/([\w./-]+)$/.exec(ref)?.[1];
  if (!branch) throw new Error(`CASHIER_CONTRACT_REF is not a branch of origin: ${ref}`);
  git('fetch', '--no-tags', '--filter=blob:none', 'origin', branch);
  const source = git('show', `FETCH_HEAD:${CONTRACT}`);
  console.log(`[cashier-contract] judged by ${ref} at ${git('rev-parse', 'FETCH_HEAD').trim()}.`);
  return source;
}

export function readPsqlFreeContract(source = contractSource()) {
  const unsupported = source
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('\\') && line !== '\\set ON_ERROR_STOP on');
  if (unsupported.length) {
    throw new Error(`Cashier release contract contains unsupported psql commands: ${unsupported}`);
  }
  return source
    .split('\n')
    .filter((line) => line.trim() !== '\\set ON_ERROR_STOP on')
    .join('\n');
}

export function databaseConfig(environment = process.env) {
  if (environment.SUPABASE_DB_URL) {
    return {
      connectionString: environment.SUPABASE_DB_URL,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 8_000,
      query_timeout: 90_000,
    };
  }

  if (!environment.SUPABASE_DB_PASSWORD) {
    throw new Error('SUPABASE_DB_PASSWORD or SUPABASE_DB_URL is required.');
  }
  return {
    host: environment.SUPABASE_DB_HOST || DEFAULT_HOST,
    port: Number(environment.SUPABASE_DB_PORT || 6543),
    database: environment.SUPABASE_DB_NAME || 'postgres',
    user: environment.SUPABASE_DB_USER || DEFAULT_USER,
    password: environment.SUPABASE_DB_PASSWORD,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 8_000,
    query_timeout: 90_000,
  };
}

export async function certifyCashierContract({
  environment = process.env,
  ClientClass = Client,
} = {}) {
  const client = new ClientClass(databaseConfig(environment));
  await client.connect();
  try {
    await client.query(readPsqlFreeContract());
    console.log('[cashier-contract] versions, hashes, ACLs, RLS, triggers and indexes verified.');

    const fixture = await client.query(`
      WITH candidates AS (
        SELECT c.owner_id AS user_id, c.id AS club_id, 0 AS priority
        FROM public.clubs c
        JOIN auth.users u ON u.id = c.owner_id
        WHERE c.owner_id IS NOT NULL
        UNION ALL
        SELECT cm.user_id, cm.club_id, 1 AS priority
        FROM public.club_members cm
        JOIN auth.users u ON u.id = cm.user_id
        WHERE coalesce(cm.status, 'active') IN ('active', 'approved')
          AND cm.role IN ('co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
      )
      SELECT candidate.user_id::text AS user_id, candidate.club_id::text AS club_id
      FROM candidates candidate
      WHERE (
        SELECT count(*)
        FROM public.rate_limits limiter
        WHERE limiter.user_id = candidate.user_id
          AND limiter.action = 'cashier_operation'
          AND limiter.created_at > now() - interval '1 minute'
      ) < 120
      ORDER BY priority, user_id
      LIMIT 1
    `);
    const canary = fixture.rows[0];
    if (!canary?.user_id || !canary?.club_id) {
      throw new Error('Cashier telemetry RPC has no authorized production fixture.');
    }

    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL ROLE authenticated');
      await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [canary.user_id]);
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: canary.user_id, role: 'authenticated' }),
      ]);
      const telemetry = await client.query(
        `SELECT public.fn_record_cashier_operation(
          $1::uuid, 'roster_page_succeeded', 'roster', 1, 0, 0, NULL, NULL, NULL
        ) AS recorded`,
        [canary.club_id]
      );
      if (telemetry.rows[0]?.recorded !== true) {
        throw new Error('Cashier telemetry RPC refused an authorized production fixture.');
      }
    } finally {
      await client.query('ROLLBACK');
    }
    console.log('[cashier-contract] authenticated telemetry RPC verified and rolled back.');
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  certifyCashierContract().catch((error) => {
    console.error(`[cashier-contract] FAILED: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}
