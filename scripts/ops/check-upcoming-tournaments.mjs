#!/usr/bin/env node
/**
 * Pre-start invariant validator for scheduled tournaments (`TournamentNeverStarted` prevention).
 *
 * Inspects upcoming scheduled tournaments (default T-5m window) and validates:
 *   1. Valid parseable `start_time`
 *   2. Non-null, valid `blind_structure` (array with >= 1 valid blind level)
 *   3. Active `club_id` pointer (exists and active when club catalog is provided)
 *   4. Active `union_id` pointer (when union_id is set and union catalog is provided)
 *   5. Non-terminal satellite target parent state (when `satellite_target_id` is set)
 *
 * Usage:
 *   node scripts/ops/check-upcoming-tournaments.mjs --input <fixture.json> [--window-minutes 5] [--json]
 *   DATABASE_URL=... node scripts/ops/check-upcoming-tournaments.mjs [--window-minutes 5] [--json]
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_WINDOW_MINUTES = 5;

const SCHEDULED_STATUSES = new Set(['scheduled', 'registering', 'announced', 'upcoming', 'late_reg']);
const TERMINAL_STATUSES = new Set([
  'completed',
  'cancelled',
  'canceled',
  'archived',
  'failed',
  'settled',
  'finished',
  'aborted',
]);
const INACTIVE_ENTITY_STATUSES = new Set(['deleted', 'archived', 'suspended', 'closed', 'disabled', 'inactive']);

function parseBlindStructureField(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function isValidBlindLevel(level) {
  if (!level || typeof level !== 'object' || Array.isArray(level)) return false;
  if (level.is_break === true || level.isBreak === true) return true;
  const sb = Number(level.small_blind ?? level.smallBlind ?? level.sb);
  const bb = Number(level.big_blind ?? level.bigBlind ?? level.bb);
  const dur = Number(level.duration_minutes ?? level.durationMinutes ?? level.duration ?? level.minutes);
  return (
    Number.isFinite(sb) &&
    sb > 0 &&
    Number.isFinite(bb) &&
    bb >= sb &&
    Number.isFinite(dur) &&
    dur > 0
  );
}

function isEntityActive(entity) {
  if (!entity || typeof entity !== 'object') return false;
  if (entity.is_active === false || entity.active === false) return false;
  if (entity.deleted_at) return false;
  const status = String(entity.status || '').toLowerCase();
  if (status && INACTIVE_ENTITY_STATUSES.has(status)) return false;
  return true;
}

/**
 * Validate pre-start invariants for one scheduled tournament row.
 * Returns `{ id, name, startTime, ok, blockers }`.
 */
export function validateUpcomingTournament(
  tournament,
  { nowMs = Date.now(), clubsById = null, unionsById = null, targetsById = null } = {}
) {
  const blockers = [];
  const id = tournament?.id ?? null;
  const name = tournament?.name ?? '(unnamed)';
  const startTime = tournament?.start_time ?? null;

  // 1. Valid start_time
  const startMs = typeof startTime === 'string' ? Date.parse(startTime) : NaN;
  if (!startTime || !Number.isFinite(startMs)) {
    blockers.push({
      code: 'invalid_start_time',
      message: `Tournament ${id ?? name} has missing or unparseable start_time (${String(startTime)}).`,
    });
  } else if (startMs < nowMs - 60_000) {
    blockers.push({
      code: 'start_time_already_past',
      message: `Tournament ${id ?? name} start_time (${startTime}) is already past now by ${Math.round((nowMs - startMs) / 1000)}s.`,
    });
  }

  // 2. Non-null, valid blind_structure
  const blinds = parseBlindStructureField(tournament?.blind_structure);
  if (!blinds || blinds.length === 0) {
    blockers.push({
      code: 'missing_blind_structure',
      message: `Tournament ${id ?? name} has null or empty blind_structure.`,
    });
  } else {
    const playableLevels = blinds.filter((lvl) => !(lvl?.is_break === true || lvl?.isBreak === true));
    if (playableLevels.length === 0 || !blinds.every(isValidBlindLevel)) {
      blockers.push({
        code: 'invalid_blind_structure',
        message: `Tournament ${id ?? name} has malformed blind_structure levels.`,
      });
    }
  }

  // 3. Active club pointer
  const clubId = tournament?.club_id ?? null;
  if (!clubId) {
    blockers.push({
      code: 'missing_club_id',
      message: `Tournament ${id ?? name} has no club_id pointer.`,
    });
  } else if (clubsById) {
    const club = clubsById instanceof Map ? clubsById.get(clubId) : clubsById[clubId];
    if (!club) {
      blockers.push({
        code: 'club_not_found',
        message: `Tournament ${id ?? name} references missing club_id ${clubId}.`,
      });
    } else if (!isEntityActive(club)) {
      blockers.push({
        code: 'club_inactive',
        message: `Tournament ${id ?? name} references inactive club ${clubId} (status=${club.status ?? 'inactive'}).`,
      });
    }
  }

  // 4. Active union pointer (when union_id is set)
  const unionId = tournament?.union_id ?? null;
  if (unionId && unionsById) {
    const union = unionsById instanceof Map ? unionsById.get(unionId) : unionsById[unionId];
    if (!union) {
      blockers.push({
        code: 'union_not_found',
        message: `Tournament ${id ?? name} references missing union_id ${unionId}.`,
      });
    } else if (!isEntityActive(union)) {
      blockers.push({
        code: 'union_inactive',
        message: `Tournament ${id ?? name} references inactive union ${unionId} (status=${union.status ?? 'inactive'}).`,
      });
    }
  }

  // 5. Non-terminal satellite target parent state
  const targetId = tournament?.satellite_target_id ?? null;
  if (targetId && targetsById) {
    const target = targetsById instanceof Map ? targetsById.get(targetId) : targetsById[targetId];
    if (!target) {
      blockers.push({
        code: 'satellite_target_not_found',
        message: `Satellite tournament ${id ?? name} references missing target ${targetId}.`,
      });
    } else {
      const targetStatus = String(target.status || '').toLowerCase();
      if (TERMINAL_STATUSES.has(targetStatus)) {
        blockers.push({
          code: 'satellite_target_terminal',
          message: `Satellite tournament ${id ?? name} targets terminal tournament ${targetId} (status=${target.status}).`,
        });
      }
    }
  }

  return {
    id,
    name,
    startTime,
    ok: blockers.length === 0,
    blockers,
  };
}

/**
 * Evaluate a list of tournaments for pre-start invariants.
 * By default filters to scheduled/registering tournaments starting within `windowMinutes`
 * (or already overdue up to 30m, or with missing start_time).
 */
export function evaluateUpcomingTournaments(
  tournaments,
  {
    nowMs = Date.now(),
    windowMinutes = DEFAULT_WINDOW_MINUTES,
    filterByWindow = true,
    clubsById = null,
    unionsById = null,
    targetsById = null,
  } = {}
) {
  const windowMs = Math.max(0, Number(windowMinutes) || DEFAULT_WINDOW_MINUTES) * 60_000;
  const candidates = (tournaments || []).filter((t) => {
    if (!t || typeof t !== 'object') return false;
    const status = String(t.status || '').toLowerCase();
    if (status && !SCHEDULED_STATUSES.has(status)) return false;
    if (!filterByWindow) return true;
    if (!t.start_time) return true;
    const startMs = Date.parse(String(t.start_time));
    if (!Number.isFinite(startMs)) return true;
    return startMs <= nowMs + windowMs;
  });

  const results = candidates.map((t) =>
    validateUpcomingTournament(t, { nowMs, clubsById, unionsById, targetsById })
  );
  const blocked = results.filter((r) => !r.ok);
  return {
    checkedCount: results.length,
    blockedCount: blocked.length,
    ok: blocked.length === 0,
    results,
  };
}

export function parseCliArgs(argv) {
  let inputPath = null;
  let windowMinutes = DEFAULT_WINDOW_MINUTES;
  let json = false;
  let filterByWindow = true;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--input' && argv[i + 1]) {
      inputPath = argv[++i];
    } else if (arg === '--window-minutes' && argv[i + 1]) {
      windowMinutes = Number(argv[++i]);
    } else if (arg === '--all') {
      filterByWindow = false;
    } else if (arg === '--json') {
      json = true;
    }
  }
  return { inputPath, windowMinutes, json, filterByWindow };
}

async function loadFromDatabase(windowMinutes) {
  let Client;
  try {
    ({ Client } = createRequire(process.cwd() + '/')('pg'));
  } catch {
    ({ Client } = createRequire(import.meta.url)('pg'));
  }
  const db = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await db.connect();
  try {
    await db.query("SET statement_timeout = '15s'");
    const { rows: tournaments } = await db.query(
      `SELECT id, name, status, start_time, blind_structure, club_id, union_id, satellite_target_id
         FROM public.tournaments
        WHERE lower(status) IN ('scheduled', 'registering', 'announced', 'upcoming')
          AND (start_time IS NULL OR start_time <= now() + ($1::int * interval '1 minute'))
        ORDER BY start_time ASC NULLS FIRST`,
      [Math.max(1, Math.ceil(windowMinutes))]
    );
    const clubIds = [...new Set(tournaments.map((t) => t.club_id).filter(Boolean))];
    const unionIds = [...new Set(tournaments.map((t) => t.union_id).filter(Boolean))];
    const targetIds = [...new Set(tournaments.map((t) => t.satellite_target_id).filter(Boolean))];

    const clubsById = new Map();
    if (clubIds.length > 0) {
      const { rows } = await db.query(
        'SELECT id, is_active FROM public.clubs WHERE id = ANY($1::uuid[])',
        [clubIds]
      );
      for (const r of rows) clubsById.set(r.id, r);
    }
    const unionsById = new Map();
    if (unionIds.length > 0) {
      const { rows } = await db.query(
        'SELECT id, is_active FROM public.unions WHERE id = ANY($1::uuid[])',
        [unionIds]
      );
      for (const r of rows) unionsById.set(r.id, r);
    }
    const targetsById = new Map();
    if (targetIds.length > 0) {
      const { rows } = await db.query(
        'SELECT id, status FROM public.tournaments WHERE id = ANY($1::uuid[])',
        [targetIds]
      );
      for (const r of rows) targetsById.set(r.id, r);
    }
    return { tournaments, clubsById, unionsById, targetsById };
  } finally {
    await db.end();
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  let data;
  if (opts.inputPath) {
    const parsed = JSON.parse(readFileSync(opts.inputPath, 'utf8'));
    data = {
      tournaments: Array.isArray(parsed) ? parsed : parsed.tournaments || [],
      clubsById: parsed.clubsById || null,
      unionsById: parsed.unionsById || null,
      targetsById: parsed.targetsById || null,
    };
  } else if (process.env.DATABASE_URL) {
    data = await loadFromDatabase(opts.windowMinutes);
  } else {
    console.error('usage: check-upcoming-tournaments.mjs --input <json> | DATABASE_URL=...');
    process.exit(2);
  }

  const report = evaluateUpcomingTournaments(data.tournaments, {
    windowMinutes: opts.windowMinutes,
    filterByWindow: opts.filterByWindow,
    clubsById: data.clubsById,
    unionsById: data.unionsById,
    targetsById: data.targetsById,
  });

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `check-upcoming-tournaments: checked=${report.checkedCount} blocked=${report.blockedCount}`
    );
    for (const r of report.results.filter((item) => !item.ok)) {
      for (const b of r.blockers) {
        console.log(`  BLOCKER [${b.code}] ${b.message}`);
      }
    }
  }
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`check-upcoming-tournaments failed: ${err.message}`);
    process.exit(2);
  });
}
