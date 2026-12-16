#!/usr/bin/env node
/**
 * Read-only PostgREST relationship smoke probe.
 *
 * Verifies that critical PostgREST view-to-table foreign-key embeds
 * (e.g., `tournament_players_public` -> `profiles!user_id`) resolve cleanly
 * in the live schema cache and never regress to `PGRST200`.
 *
 * Usage:
 *   SUPABASE_URL=https://... SUPABASE_ANON_KEY=... node scripts/ops/postgrest-embed-smoke.mjs
 */
import { pathToFileURL } from 'node:url';
import { supabaseServerHeaders } from '../ci/supabase-auth-headers.mjs';

export function buildEmbedProbeHeaders(apiKey) {
  if (apiKey.startsWith('sb_publishable_')) {
    return { apikey: apiKey };
  }
  return supabaseServerHeaders(apiKey);
}

export const PROBE_LATENCY_WARN_MS = 1_500;

export const CRITICAL_EMBED_PROBES = [
  {
    name: 'tournament_players_public -> profiles!user_id',
    // Filter by an indexed PK sentinel so PostgREST validates the FK embed
    // during query planning in <5 ms instead of scanning millions of rows
    // and hitting Postgres 57014 statement_timeout.
    path: '/rest/v1/tournament_players_public?select=id,profile:profiles!user_id(player_number)&id=eq.00000000-0000-0000-0000-000000000000&limit=1',
  },
  {
    name: 'clubs core read',
    path: '/rest/v1/clubs?select=id,name&id=eq.00000000-0000-0000-0000-000000000000&limit=1',
  },
  {
    name: 'tables core read',
    path: '/rest/v1/tables?select=id,status&id=eq.00000000-0000-0000-0000-000000000000&limit=1',
  },
  {
    name: 'tournaments core read',
    path: '/rest/v1/tournaments?select=id,status&id=eq.00000000-0000-0000-0000-000000000000&limit=1',
  },
];

export function evaluateEmbedProbeResponse(status, bodyText) {
  const lower = String(bodyText ?? '').toLowerCase();
  if (lower.includes('pgrst200') || lower.includes('could not find a relationship')) {
    return {
      ok: false,
      reason: `PostgREST relationship missing (HTTP ${status}): ${String(bodyText).slice(0, 200)}`,
    };
  }
  if (status >= 200 && status < 300) {
    return { ok: true, reason: `HTTP ${status}` };
  }
  // 403 from RLS/privilege check after PostgREST parsed the FK embed proves
  // the relationship resolved without PGRST200. 401 (invalid/expired JWT) is
  // rejected before query/embed resolution and MUST fail so auth errors never
  // produce a false-green smoke check.
  if (status === 403) {
    return { ok: true, reason: `HTTP ${status} (RLS-gated, relationship resolved)` };
  }
  return {
    ok: false,
    reason: `Unexpected HTTP ${status}: ${String(bodyText).slice(0, 200)}`,
  };
}

async function main() {
  const baseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').replace(
    /\/+$/,
    ''
  );
  const apiKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    '';

  if (!baseUrl || !apiKey) {
    console.error('Set SUPABASE_URL and SUPABASE_ANON_KEY (or SUPABASE_SERVICE_ROLE_KEY).');
    process.exit(2);
  }

  let failed = false;
  for (const probe of CRITICAL_EMBED_PROBES) {
    const startedAt = Date.now();
    const res = await fetch(`${baseUrl}${probe.path}`, {
      headers: buildEmbedProbeHeaders(apiKey),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    const elapsedMs = Date.now() - startedAt;
    const verdict = evaluateEmbedProbeResponse(res.status, text);
    if (!verdict.ok) {
      console.error(`FAIL [${probe.name}] (${elapsedMs}ms): ${verdict.reason}`);
      failed = true;
    } else if (elapsedMs > PROBE_LATENCY_WARN_MS) {
      console.warn(
        `WARN [${probe.name}] (${elapsedMs}ms > ${PROBE_LATENCY_WARN_MS}ms): ${verdict.reason}`
      );
    } else {
      console.log(`OK [${probe.name}] (${elapsedMs}ms): ${verdict.reason}`);
    }
  }
  if (failed) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('postgrest-embed-smoke error:', err);
    process.exit(1);
  });
}
