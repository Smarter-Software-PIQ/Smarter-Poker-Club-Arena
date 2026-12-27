#!/usr/bin/env node
/**
 * Dynamic Vitest worker cap for Ops Mac under external-SSD, multi-worktree,
 * or memory-pressure load (2026-12-26).
 *
 * Prevents swap spikes before they start by capping default Vitest worker
 * counts when running on macOS under `/Volumes/` external SSDs, concurrent
 * active heavy-queue tickets/worktrees, or elevated kernel memory pressure /
 * swap usage. An explicit `VITEST_MAX_WORKERS` or `VITEST_MAX_THREADS` from
 * the caller is always honored (clamped to `availableCpus`).
 */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function parsePositiveInt(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw.trim())) {
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

/**
 * Pure computation of the dynamic Vitest worker cap.
 * Returns a positive integer cap, or `undefined` when no cap is needed.
 */
export function computeOpsMacWorkerCap({
  platform = process.platform,
  availableCpus = availableParallelism(),
  cwd = process.cwd(),
  pressureLevel = null,
  swapUsedMb = null,
  activeWorktrees = 1,
  explicitMaxWorkers = undefined,
  explicitMaxThreads = undefined,
  ci = false,
} = {}) {
  const cpus = Number.isSafeInteger(availableCpus) && availableCpus > 0 ? availableCpus : 1;

  // Explicit caller override always wins (clamped to physical CPU allowance).
  const explicit =
    parsePositiveInt(explicitMaxWorkers) ?? parsePositiveInt(explicitMaxThreads);
  if (explicit !== null) {
    return Math.min(cpus, explicit);
  }

  // Hosted CI and non-macOS hosts are governed by their own worker budget.
  if (ci || platform !== 'darwin') {
    return undefined;
  }

  const pressure = Number.isFinite(Number(pressureLevel)) ? Number(pressureLevel) : 1;
  const swap = Number.isFinite(Number(swapUsedMb)) ? Number(swapUsedMb) : 0;
  const worktrees = Number.isSafeInteger(activeWorktrees) && activeWorktrees > 0 ? activeWorktrees : 1;
  const onExternalSsd = typeof cwd === 'string' && cwd.startsWith('/Volumes/');

  // Critical memory pressure or >=16 GiB swap: single worker to prevent thrash.
  if (pressure >= 4 || swap >= 16_384) {
    return 1;
  }

  // Warn memory pressure or >=4 GiB swap: cap at 2 workers.
  if (pressure >= 2 || swap >= 4_096) {
    return Math.min(cpus, 2);
  }

  // Heavy multi-worktree contention (>=4 concurrent jobs): cap at 2 workers.
  if (worktrees >= 4) {
    return Math.min(cpus, 2);
  }

  // External SSD worktree or >=2 concurrent jobs: cap to slot share (max 4).
  if (onExternalSsd || worktrees >= 2) {
    const slotShare = Math.max(2, Math.floor(cpus / 7));
    return Math.min(cpus, Math.min(4, slotShare));
  }

  return undefined;
}

function parseSwapUsedMb(raw) {
  const m = /used\s*=\s*([0-9]+(?:\.[0-9]+)?)\s*([KMGkmg])/.exec(String(raw ?? ''));
  if (!m) return null;
  const val = Number(m[1]);
  const unit = m[2].toUpperCase();
  if (unit === 'G') return Math.round(val * 1024);
  if (unit === 'K') return Math.round(val / 1024);
  return Math.round(val);
}

/**
 * Best-effort read of macOS memory pressure, swap usage, and active heavy-queue
 * ticket count. Never throws; unknown signals fail open.
 */
export function detectOpsMacHostSignals({
  cwd = process.cwd(),
  queueDir = process.env.CA_HEAVY_QUEUE_DIR || join(homedir(), '.cache', 'club-arena-heavy-queue'),
} = {}) {
  let pressureLevel = null;
  let swapUsedMb = null;
  let activeWorktrees = 1;

  if (process.platform === 'darwin') {
    try {
      const out = execFileSync('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const parsed = Number(out.trim());
      if (Number.isFinite(parsed)) pressureLevel = parsed;
    } catch {
      /* fail open */
    }
    try {
      const out = execFileSync('sysctl', ['-n', 'vm.swapusage'], {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      swapUsedMb = parseSwapUsedMb(out);
    } catch {
      /* fail open */
    }
  }

  try {
    const ticketsDir = join(queueDir, 'tickets');
    const running = readdirSync(ticketsDir).filter((name) => name.endsWith('.run')).length;
    if (running > activeWorktrees) activeWorktrees = running;
  } catch {
    /* queue directory may not exist */
  }

  return {
    platform: process.platform,
    availableCpus: availableParallelism(),
    cwd,
    pressureLevel,
    swapUsedMb,
    activeWorktrees,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const signals = detectOpsMacHostSignals();
  const cap = computeOpsMacWorkerCap({
    ...signals,
    explicitMaxWorkers: process.env.VITEST_MAX_WORKERS,
    explicitMaxThreads: process.env.VITEST_MAX_THREADS,
    ci: Boolean(process.env.CI),
  });
  if (cap !== undefined) {
    process.stdout.write(`${cap}\n`);
  }
}
