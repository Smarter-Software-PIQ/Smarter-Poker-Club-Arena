/**
 * Static regression guard: forbid UTC-date `vi.setSystemTime(...)` against
 * local/Pacific fixtures (2026-12-26).
 *
 * Calling `vi.setSystemTime(new Date(new Date().toISOString().slice(0, 10) + ...))`
 * drifts by one calendar day every evening between 00:00 and 08:00 UTC
 * (4:00 PM–midnight Pacific), breaking tests that compare local/Pacific dates
 * against UTC dates (as happened in `club-data-rake-refresh.test.tsx`).
 *
 * Always pin a deterministic fixed timestamp literal (e.g.
 * `vi.setSystemTime(new Date('2026-12-26T12:00:00Z'))`) or construct from
 * explicit local calendar components.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const REPO_ROOT = join(__dirname, '..', '..');
const TESTS_ROOT = join(REPO_ROOT, 'tests');
const SELF_REL = 'tests/unit/noUtcDateFakeClockDrift.test.ts';

// Direct inline usage inside vi.setSystemTime(...)
const DIRECT_UTC_DATE_IN_SET_SYSTEM_TIME_RE =
  /vi\.setSystemTime\s*\([^;]*?toISOString\s*\(\s*\)\s*\.(?:slice\s*\(\s*0\s*,\s*10\s*\)|substring\s*\(\s*0\s*,\s*10\s*\)|split\s*\(\s*['"]T['"]\s*\)\s*\[\s*0\s*\])/gs;

// Indirect variable assignment: const <var> = new Date().toISOString().slice(0, 10); ... vi.setSystemTime(...<var>...)
const UTC_DATE_VAR_DECL_RE =
  /(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*[^;\n]*?toISOString\s*\(\s*\)\s*\.(?:slice\s*\(\s*0\s*,\s*10\s*\)|substring\s*\(\s*0\s*,\s*10\s*\)|split\s*\(\s*['"]T['"]\s*\)\s*\[\s*0\s*\])/g;

export interface UtcClockDriftViolation {
  file: string;
  line: number;
  snippet: string;
}

function lineNumberAt(source: string, index: number): number {
  return source.slice(0, index).split('\n').length;
}

export function findUtcDateFakeClockViolations(
  source: string,
  file: string
): UtcClockDriftViolation[] {
  const violations: UtcClockDriftViolation[] = [];
  const seenLines = new Set<number>();

  DIRECT_UTC_DATE_IN_SET_SYSTEM_TIME_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DIRECT_UTC_DATE_IN_SET_SYSTEM_TIME_RE.exec(source)) !== null) {
    const line = lineNumberAt(source, match.index);
    if (!seenLines.has(line)) {
      seenLines.add(line);
      violations.push({
        file,
        line,
        snippet: match[0].replace(/\s+/g, ' '),
      });
    }
  }

  UTC_DATE_VAR_DECL_RE.lastIndex = 0;
  const utcDateVars: string[] = [];
  while ((match = UTC_DATE_VAR_DECL_RE.exec(source)) !== null) {
    utcDateVars.push(match[1]);
  }
  for (const varName of utcDateVars) {
    const useRe = new RegExp(`vi\\.setSystemTime\\s*\\([^;]*?\\b${varName}\\b`, 'gs');
    let useMatch: RegExpExecArray | null;
    while ((useMatch = useRe.exec(source)) !== null) {
      const line = lineNumberAt(source, useMatch.index);
      if (!seenLines.has(line)) {
        seenLines.add(line);
        violations.push({
          file,
          line,
          snippet: useMatch[0].replace(/\s+/g, ' '),
        });
      }
    }
  }

  return violations;
}

function walkTestFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '_archive' || entry.name === 'fixtures') {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTestFiles(full));
    } else if (/\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('noUtcDateFakeClockDrift scanner', () => {
  it('flags direct vi.setSystemTime using new Date().toISOString().slice(0, 10)', () => {
    const bad = [
      'vi.useFakeTimers();',
      "vi.setSystemTime(new Date(new Date().toISOString().slice(0, 10) + 'T12:00:00Z'));",
    ].join('\n');
    const found = findUtcDateFakeClockViolations(bad, 'example.test.ts');
    expect(found).toHaveLength(1);
    expect(found[0].line).toBe(2);
  });

  it('flags template literal and split("T")[0] variants', () => {
    const bad = [
      'vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00Z`));',
      "vi.setSystemTime(\n  new Date(new Date().toISOString().split('T')[0] + 'T09:00:00')\n);",
    ].join('\n');
    const found = findUtcDateFakeClockViolations(bad, 'example.test.ts');
    expect(found).toHaveLength(2);
  });

  it('flags indirect UTC date variable passed into vi.setSystemTime', () => {
    const bad = [
      'const todayUtc = new Date().toISOString().slice(0, 10);',
      'vi.setSystemTime(new Date(`${todayUtc}T12:00:00Z`));',
    ].join('\n');
    const found = findUtcDateFakeClockViolations(bad, 'example.test.ts');
    expect(found).toHaveLength(1);
    expect(found[0].line).toBe(2);
  });

  it('allows fixed ISO timestamp literals and local calendar dates', () => {
    const good = [
      "vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));",
      'vi.setSystemTime(new Date(2026, 11, 26, 12, 0, 0));',
      "const iso = new Date('2026-12-26T12:00:00Z').toISOString();",
    ].join('\n');
    expect(findUtcDateFakeClockViolations(good, 'example.test.ts')).toEqual([]);
  });
});

describe('repo-wide tests/ scan for UTC-date fake clock drift', () => {
  it('contains zero UTC-date vi.setSystemTime calls across tests/', () => {
    const violations: UtcClockDriftViolation[] = [];
    for (const fullPath of walkTestFiles(TESTS_ROOT)) {
      const rel = relative(REPO_ROOT, fullPath).replace(/\\/g, '/');
      if (rel === SELF_REL) continue;
      const source = readFileSync(fullPath, 'utf8');
      if (!source.includes('setSystemTime') || !source.includes('toISOString')) continue;
      violations.push(...findUtcDateFakeClockViolations(source, rel));
    }
    expect(
      violations,
      'Replace UTC-date vi.setSystemTime(...) with a fixed timestamp literal to prevent 00:00-08:00 UTC midnight drift.'
    ).toEqual([]);
  });
});
