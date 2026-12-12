/**
 * scripts/dr/engine-secret-names.mjs compares secret NAMES (engine code vs the
 * engine host vs GitHub Actions) and must never carry a value. These cases pin
 * the refusals that keep a value out of its output.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
// @ts-expect-error - plain ESM script without type declarations
import * as names from '../../scripts/dr/engine-secret-names.mjs';

const SCRIPT = resolve(__dirname, '../../scripts/dr/engine-secret-names.mjs');

describe('engine secret names, never values', () => {
  it('finds the secrets the engine reads', () => {
    const expected = names.expectedNames();
    expect(expected.has('SUPABASE_SERVICE_ROLE_KEY')).toBe(true);
    expect(expected.has('INTERNAL_API_KEY')).toBe(true);
    for (const n of expected.keys()) expect(n).toMatch(/^[A-Z][A-Z0-9_]*$/);
  });

  it('the host probe answers yes/no per known name and one count, and prints nothing from the file', () => {
    const probe = names.hostProbe(['SUPABASE_SERVICE_ROLE_KEY', 'INTERNAL_API_KEY']);
    expect(probe).toContain('grep -q "^$n="');
    expect(probe).not.toMatch(/\bcat\b|sed |awk |\bsource\b|^\s*\.\s/m);
    expect(() => names.hostProbe(['X; cat /etc/shadow'])).toThrow(/non-name/);
  });

  it('refuses a host answer that could carry a value', () => {
    expect(() => names.parsePresence('SUPABASE_SERVICE_ROLE_KEY=eyJhbGci\n__total 1\n')).toThrow(
      /refusing/
    );
    expect(() => names.parsePresence('INTERNAL_API_KEY present abc\n__total 1\n')).toThrow(
      /refusing/
    );
    expect(() => names.parsePresence('INTERNAL_API_KEY present\n')).toThrow(/no total/);
    expect(() => names.parsePresence('__unreadable\n')).toThrow(/unreadable/);
    expect(() => names.parseActions('ci-main SECRET=value\n')).toThrow(/refusing/);
  });

  it('counts only a missing REQUIRED secret as a failure', () => {
    const expected = new Map([
      ['SUPABASE_SERVICE_ROLE_KEY', new Set(['a.ts'])],
      ['FAULT_INJECTION_TOKEN', new Set(['b.ts'])],
    ]);
    const optionalMissing = names.report(
      expected,
      new Map([
        ['SUPABASE_SERVICE_ROLE_KEY', true],
        ['FAULT_INJECTION_TOKEN', false],
      ]),
      5,
      new Map([['SUPABASE_SERVICE_ROLE_KEY', ['ci-main']]])
    );
    expect(optionalMissing.missing).toBe(0);
    expect(optionalMissing.text).toContain('absent (optional)');
    expect(optionalMissing.text).toContain('| ci-main |');
    const requiredMissing = names.report(
      expected,
      new Map([['SUPABASE_SERVICE_ROLE_KEY', false]]),
      5,
      new Map()
    );
    expect(requiredMissing.missing).toBe(1);
    expect(requiredMissing.text).toContain('ABSENT (required)');
  });

  it('the CLI says UNKNOWN (exit 3) when it cannot read an input, and reports otherwise', () => {
    const dir = mkdtempSync(join(tmpdir(), 'esn-'));
    const missing = spawnSync('node', [SCRIPT, 'report', '--host-presence', join(dir, 'nope')], {
      encoding: 'utf8',
    });
    expect(missing.status).toBe(3);
    expect(missing.stderr).toContain('UNKNOWN');
    const host = join(dir, 'host.txt');
    writeFileSync(
      host,
      'SUPABASE_SERVICE_ROLE_KEY present\nSUPABASE_ANON_KEY present\nINTERNAL_API_KEY present\n__total 9\n'
    );
    const ok = spawnSync('node', [SCRIPT, 'report', '--host-presence', host], { encoding: 'utf8' });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('Host env file holds 9 NAME= line(s)');
    const usage = spawnSync('node', [SCRIPT, 'report'], { encoding: 'utf8' });
    expect(usage.status).toBe(2);
  });
});
