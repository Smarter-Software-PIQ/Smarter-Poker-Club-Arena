/**
 * LAW (2026-12-11): a boot never starts a unit for a run that ended.
 *
 * At 04:41 CST on 2026-12-11 the engine host rebooted for a kernel update and
 * systemd started 20 per-run units that were still enabled in
 * multi-user.target.wants for runs that ended between September and November:
 * 8 release units (each failed five times in three minutes with
 * "announcement-only owner retained") and 12 intake units whose staged script
 * was gone (status=203/EXEC every 60 seconds, no start limit, until an
 * operator stopped them). While one of them is mid-attempt it is `activating`,
 * which `newer_release_in_flight any` reads as a live owner, so a boot inside
 * a cutover's preparation can refuse the cutover.
 *
 * The units are enabled on purpose: a run cut off by a reboot is resumed by
 * the next boot. The defect was that the enablement outlived the run. Only the
 * attested terminal cleanup and a handed-off intake retired it; a release unit
 * parked by its start limit with its owner retained, and an intake that failed
 * permanently, kept theirs for good, and the image-retention hygiene then
 * removed the intake's staged script from under its enabled unit.
 *
 * The wrapper, both unit templates and the intake unit's empty drop-in list
 * are frozen protocol, so the law is kept in two places that are not:
 *
 *   1. install-engine-supervisor.sh, which every release runs before its
 *      daemon-reload, retires the boot edge of a run whose own not-after
 *      deadline has passed and for which systemd holds no process, job or
 *      pending restart. The request, intent and pin stay for diagnosis.
 *   2. retain-engine-images.sh never removes a staging directory while that
 *      run's intake unit is still enabled, so an enabled intake unit always
 *      has something to execute.
 *
 * The real function and the real hygiene program are cut out of the scripts
 * and run against a temporary unit directory and a stubbed systemctl.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPTS = resolve(__dirname, '..', 'server/scripts');
const INSTALLER = readFileSync(join(SCRIPTS, 'install-engine-supervisor.sh'), 'utf8');
const INTAKE_INSTALLER = readFileSync(join(SCRIPTS, 'install-engine-intake.sh'), 'utf8');
const RETENTION = readFileSync(join(SCRIPTS, 'retain-engine-images.sh'), 'utf8');

function fn(name: string): string {
  const start = INSTALLER.indexOf(`\n${name}() {\n`);
  expect(start, `${name} exists in install-engine-supervisor.sh`).toBeGreaterThanOrEqual(0);
  const end = INSTALLER.indexOf('\n}\n', start + 1);
  return INSTALLER.slice(start + 1, end + 3);
}

const SHA = 'a'.repeat(40);
const CONTROL = 'b'.repeat(40);
const ACTIVE_RUN = '48546418984-1';
// The not-after epoch of run 41946771405-1, one of the 8 release units.
const PASSED = 1793853370;
const AHEAD = Math.floor(Date.now() / 1000) + 3600;

type UnitState = { active?: string; sub?: string; job?: string; main?: string; control?: string };
/** What `systemctl show` printed on the host for a parked unit, in its order. */
function shown(state: UnitState = {}): string {
  return [
    `MainPID=${state.main ?? '0'}`,
    `ControlPID=${state.control ?? '0'}`,
    'LoadState=loaded',
    `ActiveState=${state.active ?? 'failed'}`,
    `SubState=${state.sub ?? 'failed'}`,
    `Job=${state.job ?? ''}`,
    '',
  ].join('\n');
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

class Host {
  readonly root = mkdtempSync(join(tmpdir(), 'ended-run-boot-edges-'));
  readonly units = join(this.root, 'systemd');
  readonly wants = join(this.units, 'multi-user.target.wants');
  readonly requests = join(this.root, 'requests');
  readonly pins = join(this.root, 'pins');
  readonly intake = join(this.root, 'intake');
  readonly states = join(this.root, 'states');
  readonly calls = join(this.root, 'calls');
  readonly bin = join(this.root, 'bin');

  constructor() {
    dirs.push(this.root);
    for (const dir of [this.wants, this.requests, this.pins, this.intake, this.states, this.bin]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(this.calls, '');
    // "FAIL" is systemctl exiting non-zero; an empty file is the empty answer
    // of a systemd re-exec; no file at all is a unit systemd cannot show.
    writeFileSync(
      join(this.bin, 'systemctl'),
      [
        '#!/usr/bin/env bash',
        `echo "$*" >> '${this.calls}'`,
        '[ "$1" = show ] || exit 0',
        `answer='${this.states}'/"$2"`,
        '[ -f "$answer" ] || exit 1',
        '[ "$(cat "$answer")" != FAIL ] || exit 1',
        'cat "$answer"',
        '',
      ].join('\n')
    );
    chmodSync(join(this.bin, 'systemctl'), 0o755);
  }

  unit(family: 'release' | 'intake', run: string, extension = 'service'): string {
    return `club-arena-engine-${family}-v1@${run}.${extension}`;
  }

  enable(family: 'release' | 'intake', run: string, extension = 'service'): string {
    const edge = join(this.wants, this.unit(family, run, extension));
    symlinkSync(join(this.units, `club-arena-engine-${family}-v1@.${extension}`), edge);
    return edge;
  }

  state(family: 'release' | 'intake', run: string, text: string): void {
    writeFileSync(join(this.states, this.unit(family, run)), text);
  }

  releaseRecords(run: string, notAfter: number, pin = true): void {
    const body = `${SHA}\nhttps://example.invalid/run\nactor\n/generation\n${CONTROL}\n${notAfter}\n`;
    writeFileSync(join(this.requests, `${run}.request`), body);
    writeFileSync(join(this.requests, `${run}.intent`), body);
    if (pin) writeFileSync(join(this.pins, `${run}.generation`), `/generation\n${CONTROL}\n`);
  }

  intakeRecords(run: string, notAfter: number): void {
    const body = `${SHA}\n${CONTROL}\nhttps://example.invalid/run\nactor\n${notAfter}\n`;
    writeFileSync(join(this.intake, `${run}.request`), body);
    writeFileSync(join(this.intake, `${run}.intent`), body);
  }

  /** A release unit parked by its start limit long after its deadline. */
  parkedRelease(run: string): string {
    this.releaseRecords(run, PASSED);
    this.state('release', run, shown());
    return this.enable('release', run);
  }

  sweep(runId: string | null = ACTIVE_RUN): {
    status: number | null;
    stderr: string;
    stdout: string;
    calls: string[];
  } {
    const script = [
      'set -euo pipefail',
      runId === null ? 'RUN_ID=""' : `RUN_ID='${runId}'`,
      `export ENGINE_SYSTEMD_UNIT_DIR='${this.units}' ENGINE_RELEASE_REQUEST_ROOT='${this.requests}'`,
      `export ENGINE_RELEASE_PIN_ROOT='${this.pins}' ENGINE_RELEASE_INTAKE_ROOT='${this.intake}'`,
      fn('retire_ended_run_boot_edges'),
      'retire_ended_run_boot_edges',
      'echo INSTALL-CONTINUES',
    ].join('\n');
    const result = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, PATH: `${this.bin}:${process.env.PATH ?? ''}` },
    });
    return {
      status: result.status,
      stderr: result.stderr,
      stdout: result.stdout,
      calls: readFileSync(this.calls, 'utf8').split('\n').filter(Boolean),
    };
  }
}

function enabled(edge: string): boolean {
  try {
    return lstatSync(edge).isSymbolicLink();
  } catch {
    return false;
  }
}

describe('LAW: a boot never starts a unit for a run that ended', () => {
  it('a release unit parked with its owner retained loses its boot edge and keeps its request, intent and pin', () => {
    const host = new Host();
    const run = '41946771405-1';
    const edge = host.parkedRelease(run);
    const result = host.sweep();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('INSTALL-CONTINUES');
    expect(enabled(edge)).toBe(false);
    expect(result.stderr).toContain(`retired club-arena-engine-release-v1@${run}.service`);
    for (const kept of [
      `requests/${run}.request`,
      `requests/${run}.intent`,
      `pins/${run}.generation`,
    ]) {
      expect(existsSync(join(host.root, kept)), kept).toBe(true);
    }
  });

  it('a permanently failed intake whose staged script is gone loses its boot edge, and its path edge with it', () => {
    const host = new Host();
    const run = '47174687783-1';
    host.intakeRecords(run, PASSED);
    host.state('intake', run, shown({ active: 'inactive', sub: 'dead' }));
    const service = host.enable('intake', run);
    const path = host.enable('intake', run, 'path');
    const result = host.sweep();
    expect(result.status, result.stderr).toBe(0);
    expect(enabled(service)).toBe(false);
    expect(enabled(path)).toBe(false);
    expect(existsSync(join(host.intake, `${run}.request`))).toBe(true);
    expect(existsSync(join(host.intake, `${run}.intent`))).toBe(true);
  });

  it('an edge with no record of its run left is retired, but a pin without its request is kept', () => {
    const host = new Host();
    host.state('release', '42052195767-1', shown({ active: 'inactive', sub: 'dead' }));
    const empty = host.enable('release', '42052195767-1');
    host.state('release', '42099609162-1', shown());
    writeFileSync(join(host.pins, '42099609162-1.generation'), `/generation\n${CONTROL}\n`);
    const pinned = host.enable('release', '42099609162-1');
    const result = host.sweep();
    expect(result.status, result.stderr).toBe(0);
    expect(enabled(empty)).toBe(false);
    expect(enabled(pinned)).toBe(true);
  });

  it('a run in flight across a reboot keeps its boot edge, however long ago its deadline passed', () => {
    const inFlight: Record<string, UnitState> = {
      'the wrapper is running after the boot': { active: 'activating', sub: 'start', main: '4242' },
      'recovery is running in ExecStopPost': {
        active: 'deactivating',
        sub: 'stop-post',
        control: '4243',
      },
      'systemd is waiting RestartSec between two attempts': {
        active: 'activating',
        sub: 'auto-restart',
      },
      'the boot queued it and has not started it yet': {
        active: 'inactive',
        sub: 'dead',
        job: '1187',
      },
      'a process is still attached': { active: 'failed', sub: 'failed', main: '4244' },
      'it is active': { active: 'active', sub: 'exited' },
    };
    for (const [why, state] of Object.entries(inFlight)) {
      const host = new Host();
      const run = '42126015699-1';
      host.releaseRecords(run, PASSED);
      host.intakeRecords(run, PASSED);
      host.state('release', run, shown(state));
      host.state('intake', run, shown(state));
      const release = host.enable('release', run);
      const intake = host.enable('intake', run);
      const result = host.sweep();
      expect(result.status, `${why}: ${result.stderr}`).toBe(0);
      expect(enabled(release), why).toBe(true);
      expect(enabled(intake), why).toBe(true);
      expect(result.stderr, why).toContain(
        'systemd still holds a process, a job or a pending restart'
      );
    }
  });

  it('a run whose deadline has not passed keeps its boot edge even when its unit has failed', () => {
    const host = new Host();
    host.releaseRecords('48540000001-1', AHEAD);
    host.state('release', '48540000001-1', shown());
    const release = host.enable('release', '48540000001-1');
    host.intakeRecords('48540000002-1', AHEAD);
    host.state('intake', '48540000002-1', shown({ active: 'inactive', sub: 'dead' }));
    const intake = host.enable('intake', '48540000002-1');
    const result = host.sweep();
    expect(result.status, result.stderr).toBe(0);
    expect(enabled(release)).toBe(true);
    expect(enabled(intake)).toBe(true);
  });

  it('the run this install belongs to is never looked at, let alone touched', () => {
    const host = new Host();
    const release = host.parkedRelease(ACTIVE_RUN);
    host.intakeRecords(ACTIVE_RUN, PASSED);
    host.state('intake', ACTIVE_RUN, shown());
    const intake = host.enable('intake', ACTIVE_RUN);
    const other = host.parkedRelease('42131597287-1');
    const result = host.sweep();
    expect(result.status, result.stderr).toBe(0);
    expect(enabled(release)).toBe(true);
    expect(enabled(intake)).toBe(true);
    expect(enabled(other)).toBe(false);
    expect(result.calls.filter((call) => call.includes(ACTIVE_RUN))).toEqual([]);
  });

  it('an install that names no run key touches nothing', () => {
    for (const runId of [null, 'not-a-run-key']) {
      const host = new Host();
      const edge = host.parkedRelease('42139090188-1');
      const result = host.sweep(runId);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain('INSTALL-CONTINUES');
      expect(enabled(edge)).toBe(true);
      expect(result.calls).toEqual([]);
    }
  });

  it('unreadable state leaves the boot edge exactly as it was', () => {
    const run = '42143493177-2';
    const unreadable: Record<string, (host: Host) => void> = {
      'systemctl exits non-zero': (host) => host.state('release', run, 'FAIL'),
      'systemctl answers nothing (a systemd re-exec)': (host) => host.state('release', run, ''),
      'systemctl answers with an empty ActiveState': (host) =>
        host.state('release', run, shown({ active: '' })),
      'systemctl answers with a field missing': (host) =>
        host.state('release', run, shown().replace('Job=\n', '')),
      'the request has the wrong number of fields': (host) =>
        writeFileSync(join(host.requests, `${run}.request`), `${SHA}\n${PASSED}\n`),
      'the request deadline is not a number': (host) =>
        writeFileSync(
          join(host.requests, `${run}.request`),
          `${SHA}\nurl\nactor\n/generation\n${CONTROL}\nsoon\n`
        ),
      'the request and the intent disagree': (host) =>
        writeFileSync(
          join(host.requests, `${run}.intent`),
          `${SHA}\nurl\nactor\n/generation\n${CONTROL}\n${PASSED + 1}\n`
        ),
      'the request is a symlink': (host) => {
        rmSync(join(host.requests, `${run}.request`));
        symlinkSync(join(host.requests, `${run}.intent`), join(host.requests, `${run}.request`));
      },
      'the request is a directory': (host) => {
        rmSync(join(host.requests, `${run}.request`));
        mkdirSync(join(host.requests, `${run}.request`));
      },
    };
    for (const [why, breakIt] of Object.entries(unreadable)) {
      const host = new Host();
      const edge = host.parkedRelease(run);
      breakIt(host);
      const result = host.sweep();
      expect(result.status, `${why}: ${result.stderr}`).toBe(0);
      expect(result.stdout, why).toContain('INSTALL-CONTINUES');
      expect(enabled(edge), why).toBe(true);
      expect(result.stderr, why).toContain(`kept club-arena-engine-release-v1@${run}.service`);
    }
  });

  it('an edge that is not the frozen v1 template symlink is left alone', () => {
    const host = new Host();
    const run = '41995246530-1';
    host.releaseRecords(run, PASSED);
    host.state('release', run, shown());
    const foreign = join(host.wants, host.unit('release', run));
    symlinkSync('/dev/null', foreign);
    host.intakeRecords(run, PASSED);
    host.state('intake', run, shown());
    const regular = join(host.wants, host.unit('intake', run));
    writeFileSync(regular, '[Unit]\n');
    const unrelated = join(host.wants, 'club-arena-engine-crash-restart.timer');
    symlinkSync(join(host.units, 'club-arena-engine-crash-restart.timer'), unrelated);
    const result = host.sweep();
    expect(result.status, result.stderr).toBe(0);
    expect(enabled(foreign)).toBe(true);
    expect(existsSync(regular)).toBe(true);
    expect(enabled(unrelated)).toBe(true);
  });

  it('the 20 units of the 2026-12-11 boot are all retired by one install and nothing else is', () => {
    const host = new Host();
    const releases = [
      '41946771405-1',
      '41995246530-1',
      '42052195767-1',
      '42099609162-1',
      '42126015699-1',
      '42131597287-1',
      '42139090188-1',
      '42143493177-2',
    ];
    const intakes = [
      '40078834914-1',
      '40284814884-1',
      '41078112969-1',
      '41316608416-1',
      '41320820404-1',
      '41339482095-1',
      '41535205131-1',
      '41995246530-1',
      '42077649784-1',
      '42126015699-1',
      '42162399056-1',
      '47174687783-1',
    ];
    const edges = [
      ...releases.map((run) => host.parkedRelease(run)),
      ...intakes.map((run) => {
        host.intakeRecords(run, PASSED);
        host.state('intake', run, shown({ active: 'inactive', sub: 'dead' }));
        return host.enable('intake', run);
      }),
    ];
    host.releaseRecords(ACTIVE_RUN, AHEAD);
    const active = host.enable('release', ACTIVE_RUN);
    const result = host.sweep();
    expect(result.status, result.stderr).toBe(0);
    expect(edges.filter(enabled)).toEqual([]);
    expect(enabled(active)).toBe(true);
    expect(result.stderr).toContain('retired 20, kept 0');
    expect(existsSync(join(host.requests, '41946771405-1.request'))).toBe(true);
    expect(existsSync(join(host.intake, '47174687783-1.request'))).toBe(true);
  });

  it('the sweep only ever reads systemd: it never reloads, stops, starts or disables anything', () => {
    const host = new Host();
    host.parkedRelease('41946771405-1');
    const result = host.sweep();
    expect(result.calls.length).toBeGreaterThan(0);
    for (const call of result.calls) expect(call).toMatch(/^show club-arena-engine-/);
    const body = fn('retire_ended_run_boot_edges');
    expect(body).not.toMatch(
      /daemon-reload|daemon-reexec|reset-failed|systemctl (enable|disable|start|stop|restart|mask|kill)/
    );
    // The one thing it removes is a boot edge; no record of a run is ever deleted.
    expect(body.match(/os\.unlink|os\.remove|os\.rename|os\.replace|rmtree/g)).toEqual([
      'os.unlink',
    ]);
    expect(body).toContain('os.unlink(os.path.join(wants, name))');
  });

  it('every install runs the sweep once, before its first daemon-reload, and it can never fail the install', () => {
    const call = INSTALLER.indexOf('\nretire_ended_run_boot_edges\n');
    expect(call).toBeGreaterThan(INSTALLER.indexOf('\nretire_ended_run_boot_edges() {\n'));
    expect(call).toBeLessThan(INSTALLER.indexOf('\nsystemctl daemon-reload'));
    expect(INSTALLER.split('\nretire_ended_run_boot_edges\n').length).toBe(2);
    expect(fn('retire_ended_run_boot_edges')).toMatch(/\n {2}return 0\n\}\n$/);
  });

  it('the frozen boundaries stay frozen: no drop-in is added to the intake unit', () => {
    // engine-release-seal.py, withdraw-waiting-engine-release.py and
    // read-scoped-release-recovery.py all require DropInPaths == '' on the
    // intake unit, so a boot guard cannot live in a drop-in there.
    expect(INSTALLER + INTAKE_INSTALLER + RETENTION).not.toContain(
      'club-arena-engine-intake-v1@.service.d'
    );
  });
});

describe('LAW: a staging directory is never pruned under its own enabled intake unit', () => {
  const MARKER = 'hygiene_counts="$(python3 -B - "$CONTROL_STAGING_ROOT"';

  function hygieneProgram(): string {
    const start = RETENTION.indexOf(MARKER);
    expect(start, 'the staging hygiene exists').toBeGreaterThanOrEqual(0);
    const body = RETENTION.indexOf('\n', start) + 1;
    return RETENTION.slice(body, RETENTION.indexOf('\nPY\n', body) + 1);
  }

  function prune(
    withEdge: 'service' | 'path' | null,
    systemdReadable = true
  ): { counts: string; staged: boolean } {
    const host = new Host();
    const run = '47174687783-1';
    const staging = join(host.root, 'control-staging');
    const stage = join(staging, run);
    mkdirSync(join(stage, 'server', 'scripts'), { recursive: true });
    writeFileSync(join(stage, 'server', 'scripts', 'engine-release-intake.sh'), '#!/bin/sh\n');
    host.intakeRecords(run, PASSED);
    const old = new Date(Date.now() - 8 * 86_400_000);
    for (const path of [
      stage,
      join(host.intake, `${run}.request`),
      join(host.intake, `${run}.intent`),
    ]) {
      utimesSync(path, old, old);
    }
    if (withEdge) host.enable('intake', run, withEdge);
    const result = spawnSync(
      'python3',
      [
        '-B',
        '-',
        staging,
        join(host.root, 'build-contexts'),
        host.intake,
        host.requests,
        '1',
        join(host.root, 'results'),
        systemdReadable ? '1' : '0',
        '',
        host.units,
      ],
      { input: hygieneProgram(), encoding: 'utf8', timeout: 60_000 }
    );
    expect(result.status, result.stderr).toBe(0);
    return { counts: result.stdout.trim(), staged: existsSync(stage) };
  }

  it('the hygiene is handed the systemd unit directory', () => {
    const line = RETENTION.slice(
      RETENTION.indexOf(MARKER),
      RETENTION.indexOf('\n', RETENTION.indexOf(MARKER))
    );
    expect(line).toContain('"${SYSTEMD_ACTIVE_KEYS:-}" "$SYSTEMD_UNIT_DIR" <<\'PY\'');
  });

  it('a week-old staging directory is kept while its intake service or path unit is enabled', () => {
    for (const edge of ['service', 'path'] as const) {
      for (const readable of [true, false]) {
        expect(prune(edge, readable), `${edge} ${readable}`).toEqual({
          counts: '0 1 0 0',
          staged: true,
        });
      }
    }
  });

  it('the same directory is collected once the boot edge is retired', () => {
    expect(prune(null)).toEqual({ counts: '1 0 0 0', staged: false });
  });
});
