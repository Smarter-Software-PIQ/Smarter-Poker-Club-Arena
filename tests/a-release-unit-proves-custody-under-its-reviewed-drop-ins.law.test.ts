/**
 * LAW (2026-12-11): a release unit proves custody under its reviewed drop-ins.
 *
 * Two custody proofs read `systemctl show` for a per-run release unit and
 * demanded an empty `DropInPaths`: `failed_routine_unit_snapshot` in
 * server/scripts/engine-release-seal.py (every later-run resolution of a
 * failed routine owner) and `loaded_stop_contract` in
 * scripts/ci/withdraw-waiting-engine-release.py (expired-announcement
 * cancellation). The demand is sound, because a drop-in can change what the
 * frozen v1 unit executes. But since 2026-11-06 the installer itself writes a
 * drop-in beside the frozen release template (#9669, bounded-restarts.conf)
 * and since 2026-12-03 a second one (#12620, hygiene-write-paths.conf), and
 * neither change touched the proofs or their fixtures. On the production host
 * every release unit, including one that ended cleanly, lists both, so
 * neither proof could succeed for any release unit.
 *
 * The check is kept, not dropped. An empty list proves as before. A release
 * service unit may additionally list only the drop-ins the installer writes,
 * each at most once, each a regular file read without following links whose
 * bytes hash to the reviewed value. Any other path, a duplicate, a symlink, a
 * missing or loosely owned file, or different bytes refuses exactly as an
 * unreviewed drop-in always did. Intake units still accept nothing but an
 * empty list (tests/a-boot-never-starts-a-unit-for-a-run-that-ended.law.test.ts
 * keeps the installer from ever writing one there).
 *
 * The two scripts are standalone, so each carries the same two constants.
 * This law derives both hashes from the installer heredocs and requires both
 * scripts to carry exactly that map, so the installer and the proofs cannot
 * drift apart again. It then runs the two real proof functions against a
 * temporary drop-in directory and requires them to agree on every case.
 *
 * `failed_custody_unit` in scripts/ci/read-scoped-release-recovery.py is
 * deliberately left at the empty list: it observes only the pinned historical
 * run 41349091113-1, grants no authority, and may read nothing but fixed
 * systemd metadata.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const INSTALLER = read('server/scripts/install-engine-supervisor.sh');
const INTAKE_INSTALLER = read('server/scripts/install-engine-intake.sh');
const SEAL = read('server/scripts/engine-release-seal.py');
const WITHDRAW = read('scripts/ci/withdraw-waiting-engine-release.py');
const READER = read('scripts/ci/read-scoped-release-recovery.py');

/** What the installer really writes: path -> sha256 of the heredoc bytes. */
function installerDropIns(): Record<string, string> {
  const template = INSTALLER.match(/^RELEASE_UNIT_V1="([^"\n]+)"$/m)?.[1];
  expect(template, 'the installer names the frozen v1 release template').toBe(
    '/etc/systemd/system/club-arena-engine-release-v1@.service'
  );
  expect(INSTALLER).toContain('\nRELEASE_UNIT_V1_DROPIN_DIR="$RELEASE_UNIT_V1.d"\n');
  const out: Record<string, string> = {};
  const target = /^([A-Z0-9_]+)="\$RELEASE_UNIT_V1_DROPIN_DIR\/([A-Za-z0-9-]+\.conf)"$/gm;
  for (const m of INSTALLER.matchAll(target)) {
    const [, variable, name] = m;
    const staged = INSTALLER.match(
      new RegExp(`^(NEXT_[A-Z_]+)="\\$RELEASE_UNIT_V1_DROPIN_DIR/\\.${name}\\.next\\.\\$\\$"$`, 'm')
    )?.[1];
    expect(staged, `${name} is staged beside its target`).toBeTruthy();
    const open = `cat > "$${staged}" <<'DROPIN'\n`;
    expect(INSTALLER.split(open).length, `${name} has exactly one quoted heredoc`).toBe(2);
    const body = `${INSTALLER.split(open)[1].split('\nDROPIN\n')[0]}\n`;
    expect(INSTALLER, `${name} is moved onto its target`).toContain(
      `mv -T "$${staged}" "$${variable}"`
    );
    out[`${template}.d/${name}`] = createHash('sha256').update(body).digest('hex');
  }
  return out;
}

const HARNESS = String.raw`
import contextlib, hashlib, importlib.util, io, json, os, stat, sys, time
from pathlib import Path
from types import SimpleNamespace

root, work = Path(sys.argv[1]), Path(sys.argv[2]).resolve(strict=True)
bodies = {k: v.encode() for k, v in json.loads(sys.argv[3]).items()}
for name in tuple(os.environ):
    if name.startswith('GIT_'):
        os.environ.pop(name)

def load(name, relative):
    spec = importlib.util.spec_from_file_location(name, root / relative)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

seal = load('seal_under_law', 'server/scripts/engine-release-seal.py')
withdraw = load('withdraw_under_law', 'scripts/ci/withdraw-waiting-engine-release.py')
constants = {
    'seal': getattr(seal, 'RELEASE_V1_REVIEWED_DROPINS', None),
    'withdraw': getattr(withdraw, 'RELEASE_V1_REVIEWED_DROPINS', None),
    'sealDir': getattr(seal, 'RELEASE_V1_DROPIN_DIR', None),
    'withdrawDir': getattr(withdraw, 'RELEASE_V1_DROPIN_DIR', None)}
if not all(isinstance(constants[k], dict) for k in ('seal', 'withdraw')):
    print(json.dumps({'constants': constants, 'cases': {}}))
    raise SystemExit(0)

SYSTEMD = '/etc/systemd/system/'
DIR = SYSTEMD + 'club-arena-engine-release-v1@.service.d'
BOUNDED, HYGIENE = DIR + '/bounded-restarts.conf', DIR + '/hygiene-write-paths.conf'
RUN = '48783121179-1'
RELEASE = 'club-arena-engine-release-v1@' + RUN + '.service'
INTAKE = 'club-arena-engine-intake-v1@' + RUN + '.service'
INTAKE_PATH = 'club-arena-engine-intake-v1@' + RUN + '.path'

def host(path):
    text = os.fspath(path)
    return work / text[1:] if text.startswith(SYSTEMD) else Path(text)

# The fixture directory belongs to the test user, not root, and sits under a
# shared temporary directory. Only ownership and the directory write bits are
# masked; type, size, identity and the file's own mode stay real, so a symlink,
# a directory, a loose file mode and changed bytes are all really observed.
real_lstat, real_fstat, real_path_lstat = os.lstat, os.fstat, Path.lstat
def masked(info):
    mode = info.st_mode
    if stat.S_ISDIR(mode):
        mode &= ~0o022
    return SimpleNamespace(st_mode=mode, st_uid=0, st_size=info.st_size, st_dev=info.st_dev,
                           st_ino=info.st_ino, st_mtime_ns=info.st_mtime_ns, st_ctime_ns=info.st_ctime_ns)

real_bytes, real_regular = seal.failed_routine_bytes, withdraw.regular
reads = []
def seal_bytes(path, limit=65536):
    reads.append(os.fspath(path))
    return real_bytes(host(path), limit)
def withdraw_regular(path, mode=None):
    reads.append(os.fspath(path))
    return real_regular(host(path), mode)

def seal_show(unit, listed):
    prefix, extension = unit.split('@', 1)[0], unit.rsplit('.', 1)[1]
    value = {'LoadState': 'loaded', 'ActiveState': 'inactive', 'SubState': 'dead', 'UnitFileState': 'disabled',
             'Job': '', 'FragmentPath': SYSTEMD + prefix + '@.' + extension, 'DropInPaths': listed}
    if extension == 'service':
        value.update(MainPID='0', ControlPID='0', ControlGroup='',
                     Slice='system-' + prefix.replace('-', r'\x2d') + '.slice')
    return '\n'.join(k + '=' + v for k, v in value.items())

def withdraw_show(unit, listed):
    wrapper = str(withdraw.PARENT / 'engine-release-unit-wrapper-v1.sh')
    command = lambda argv: ('{ path=' + wrapper + ' ; argv[]=' + argv +
                            ' ; ignore_errors=no ; start_time=n/a ; stop_time=n/a ; pid=0 ; code=(null) ; status=0/0 }')
    value = {'ExecStart': command(wrapper + ' start ' + RUN), 'ExecStop': '',
             'ExecStopPost': command(wrapper + ' recover ' + RUN + ' ' + '$' + '{SERVICE_RESULT} $' + '{EXIT_CODE} $' + '{EXIT_STATUS}'),
             'KillMode': 'control-group', 'FragmentPath': str(withdraw.SYSTEMD / 'club-arena-engine-release-v1@.service'),
             'DropInPaths': listed, 'RequiredBy': '', 'RequisiteOf': '', 'BoundBy': '', 'ConsistsOf': '',
             'PropagatesStopTo': ''}
    return '\n'.join(k + '=' + v for k, v in value.items())

def lay(files):
    folder = host(DIR)
    if folder.is_symlink() or folder.is_file():
        folder.unlink()
    elif folder.exists():
        for child in folder.iterdir():
            child.unlink() if not child.is_dir() or child.is_symlink() else child.rmdir()
        folder.rmdir()
    for stale in (work / 'elsewhere', work / 'elsewhere.d'):
        if stale.is_dir():
            for child in stale.iterdir():
                child.unlink()
            stale.rmdir()
        elif stale.exists():
            stale.unlink()
    if files is None:
        return
    folder.mkdir(parents=True)
    os.chmod(folder, 0o755)
    for name, spec in files.items():
        path = folder / name
        kind, raw, mode = spec
        if kind == 'file':
            path.write_bytes(raw)
            os.chmod(path, mode)
        elif kind == 'symlink':
            target = work / 'elsewhere'
            target.write_bytes(raw)
            os.chmod(target, 0o644)
            path.symlink_to(target)
        elif kind == 'directory':
            path.mkdir()

def verdict(call):
    try:
        with contextlib.redirect_stderr(io.StringIO()):
            call()
        return 'proved'
    except (SystemExit, ValueError):
        return 'refused'

good = {'bounded-restarts.conf': ('file', bodies[BOUNDED], 0o644),
        'hygiene-write-paths.conf': ('file', bodies[HYGIENE], 0o644)}
def swap(name, spec):
    return {**good, name: spec}

CASES = [
    # label, unit, listed DropInPaths, files on disk
    ('release: empty list', RELEASE, '', good),
    ('release: the reviewed pair', RELEASE, BOUNDED + ' ' + HYGIENE, good),
    ('release: the reviewed pair, other order', RELEASE, HYGIENE + ' ' + BOUNDED, good),
    ('release: bounded-restarts alone', RELEASE, BOUNDED, {'bounded-restarts.conf': good['bounded-restarts.conf']}),
    ('release: hygiene-write-paths alone', RELEASE, HYGIENE, {'hygiene-write-paths.conf': good['hygiene-write-paths.conf']}),
    ('release: an extra drop-in beside the pair', RELEASE, BOUNDED + ' ' + HYGIENE + ' ' + DIR + '/override.conf',
     {**good, 'override.conf': ('file', b'[Service]\nExecStart=\nExecStart=/bin/true\n', 0o644)}),
    ('release: an extra drop-in elsewhere', RELEASE, BOUNDED + ' ' + HYGIENE + ' /run/systemd/system/' + RELEASE + '.d/x.conf', good),
    ('release: only a foreign drop-in', RELEASE, '/foreign/override.conf', good),
    ('release: reviewed name in another directory', RELEASE, SYSTEMD + RELEASE + '.d/bounded-restarts.conf', good),
    ('release: a path listed twice', RELEASE, BOUNDED + ' ' + BOUNDED, good),
    ('release: the pair with one listed twice', RELEASE, BOUNDED + ' ' + HYGIENE + ' ' + BOUNDED, good),
    ('release: doubled separator', RELEASE, BOUNDED + '  ' + HYGIENE, good),
    ('release: trailing separator', RELEASE, BOUNDED + ' ' + HYGIENE + ' ', good),
    ('release: bounded-restarts bytes altered', RELEASE, BOUNDED + ' ' + HYGIENE,
     swap('bounded-restarts.conf', ('file', bodies[BOUNDED].replace(b'StartLimitBurst=5', b'StartLimitBurst=500'), 0o644))),
    ('release: hygiene bytes gain an ExecStart', RELEASE, BOUNDED + ' ' + HYGIENE,
     swap('hygiene-write-paths.conf', ('file', bodies[HYGIENE] + b'ExecStartPre=/bin/true\n', 0o644))),
    ('release: one trailing newline added', RELEASE, BOUNDED + ' ' + HYGIENE,
     swap('bounded-restarts.conf', ('file', bodies[BOUNDED] + b'\n', 0o644))),
    ('release: the two bodies swapped', RELEASE, BOUNDED + ' ' + HYGIENE,
     {'bounded-restarts.conf': good['hygiene-write-paths.conf'], 'hygiene-write-paths.conf': good['bounded-restarts.conf']}),
    ('release: empty file', RELEASE, BOUNDED + ' ' + HYGIENE, swap('hygiene-write-paths.conf', ('file', b'', 0o644))),
    ('release: a symlink to the right bytes', RELEASE, BOUNDED + ' ' + HYGIENE,
     swap('bounded-restarts.conf', ('symlink', bodies[BOUNDED], 0o644))),
    ('release: a listed file is missing', RELEASE, BOUNDED + ' ' + HYGIENE, {'bounded-restarts.conf': good['bounded-restarts.conf']}),
    ('release: the drop-in directory is missing', RELEASE, BOUNDED + ' ' + HYGIENE, None),
    ('release: a directory where the file should be', RELEASE, BOUNDED + ' ' + HYGIENE,
     swap('hygiene-write-paths.conf', ('directory', b'', 0o755))),
    ('release: a world-writable file with the right bytes', RELEASE, BOUNDED + ' ' + HYGIENE,
     swap('bounded-restarts.conf', ('file', bodies[BOUNDED], 0o666))),
    ('release: not valid text', RELEASE, BOUNDED + ' ' + HYGIENE, swap('bounded-restarts.conf', ('file', b'\xff\xfe\x00', 0o644))),
    ('intake service: empty list', INTAKE, '', good),
    ('intake service: the reviewed pair', INTAKE, BOUNDED + ' ' + HYGIENE, good),
    ('intake service: bounded-restarts alone', INTAKE, BOUNDED, good),
    ('intake service: its own drop-in', INTAKE, SYSTEMD + 'club-arena-engine-intake-v1@.service.d/bounded-restarts.conf', good),
    ('intake path: empty list', INTAKE_PATH, '', good),
    ('intake path: the reviewed pair', INTAKE_PATH, BOUNDED + ' ' + HYGIENE, good),
]

cases = {}
with contextlib.ExitStack() as stack:
    from unittest.mock import patch
    stack.enter_context(patch.object(os, 'lstat', lambda path, *a, **k: masked(real_lstat(host(path), *a, **k))))
    stack.enter_context(patch.object(os, 'fstat', lambda fd: masked(real_fstat(fd))))
    stack.enter_context(patch.object(Path, 'lstat', lambda self: masked(real_path_lstat(self))))
    stack.enter_context(patch.object(seal, 'failed_routine_bytes', seal_bytes))
    stack.enter_context(patch.object(withdraw, 'regular', withdraw_regular))
    for label, unit, listed, files in CASES:
        lay(files)
        row = {}
        del reads[:]
        stack_seal = patch.object(seal, 'failed_routine_command', lambda command, deadline, *a, **k: seal_show(unit, listed))
        with stack_seal:
            row['seal'] = verdict(lambda: seal.failed_routine_unit_snapshot(unit, time.monotonic() + 5))
        row['sealReads'] = sorted(set(reads))
        del reads[:]
        # The stop contract exists only for the release service; the intake
        # rows ask its drop-in rule directly.
        if unit == RELEASE:
            with patch.object(withdraw, 'command', lambda args, timeout=5: withdraw_show(unit, listed)):
                row['withdraw'] = verdict(lambda: withdraw.loaded_stop_contract(unit, RUN))
        else:
            row['withdraw'] = 'proved' if withdraw.reviewed_release_dropins(unit, listed) is True else 'refused'
        row['withdrawReads'] = sorted(set(reads))
        cases[label] = row
    # A replaced drop-in directory: the reviewed names resolve through a link.
    lay(None)
    real = work / 'elsewhere.d'
    real.mkdir()
    for name, spec in good.items():
        (real / name).write_bytes(spec[1]); os.chmod(real / name, 0o644)
    host(DIR).parent.mkdir(parents=True, exist_ok=True)
    host(DIR).symlink_to(real, target_is_directory=True)
    listed = BOUNDED + ' ' + HYGIENE
    row = {}
    with patch.object(seal, 'failed_routine_command', lambda command, deadline, *a, **k: seal_show(RELEASE, listed)):
        row['seal'] = verdict(lambda: seal.failed_routine_unit_snapshot(RELEASE, time.monotonic() + 5))
    with patch.object(withdraw, 'command', lambda args, timeout=5: withdraw_show(RELEASE, listed)):
        row['withdraw'] = verdict(lambda: withdraw.loaded_stop_contract(RELEASE, RUN))
    row['sealReads'] = row['withdrawReads'] = []
    cases['release: the drop-in directory is a symlink'] = row
    host(DIR).unlink()
print(json.dumps({'constants': constants, 'cases': cases}))
`;

type Row = { seal: string; withdraw: string; sealReads: string[]; withdrawReads: string[] };
type Outcome = {
  constants: {
    seal: Record<string, string> | null;
    withdraw: Record<string, string> | null;
    sealDir: string | null;
    withdrawDir: string | null;
  };
  cases: Record<string, Row>;
};

describe('LAW: a release unit proves custody under its reviewed drop-ins', () => {
  const reviewed = installerDropIns();
  const DIR = '/etc/systemd/system/club-arena-engine-release-v1@.service.d';
  const BOUNDED = `${DIR}/bounded-restarts.conf`;
  const HYGIENE = `${DIR}/hygiene-write-paths.conf`;
  let work = '';
  let outcome: Outcome = {
    constants: { seal: null, withdraw: null, sealDir: null, withdrawDir: null },
    cases: {},
  };

  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), 'reviewed-drop-ins-'));
    const bodies: Record<string, string> = {};
    for (const [path] of Object.entries(reviewed)) {
      const name = path.split('/').pop() as string;
      const staged = name === 'bounded-restarts.conf' ? 'NEXT_DROPIN' : 'NEXT_HYGIENE_DROPIN';
      bodies[path] =
        `${INSTALLER.split(`cat > "$${staged}" <<'DROPIN'\n`)[1].split('\nDROPIN\n')[0]}\n`;
      expect(createHash('sha256').update(bodies[path]).digest('hex')).toBe(reviewed[path]);
    }
    const result = spawnSync('python3', ['-B', '-c', HARNESS, ROOT, work, JSON.stringify(bodies)], {
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    expect(result.status, `the proof harness ran\n${result.stderr}`).toBe(0);
    outcome = JSON.parse(result.stdout.trim().split('\n').pop() as string) as Outcome;
  }, 150_000);

  afterAll(() => {
    if (work) rmSync(work, { recursive: true, force: true });
  });

  const row = (label: string): Row => {
    const found = outcome.cases[label];
    expect(found, `the harness ran the case "${label}"`).toBeTruthy();
    return found;
  };

  it('the installer writes exactly two drop-ins beside the frozen release template, and none for intake', () => {
    expect(Object.keys(reviewed).sort()).toEqual([BOUNDED, HYGIENE]);
    expect(INSTALLER.match(/<<'DROPIN'\n/g)?.length).toBe(2);
    expect(INSTALLER + INTAKE_INSTALLER).not.toContain('club-arena-engine-intake-v1@.service.d');
    expect(INSTALLER + INTAKE_INSTALLER).not.toContain('club-arena-engine-intake-v1@.path.d');
  });

  it('both proofs carry exactly the paths and hashes of the installer heredocs', () => {
    expect(outcome.constants.seal).toEqual(reviewed);
    expect(outcome.constants.withdraw).toEqual(reviewed);
    expect(outcome.constants.sealDir).toBe(DIR);
    expect(outcome.constants.withdrawDir).toBe(DIR);
    // One literal definition per script, so a second copy cannot disagree.
    for (const source of [SEAL, WITHDRAW]) {
      expect(source.match(/^RELEASE_V1_REVIEWED_DROPINS = \{$/gm)?.length).toBe(1);
      for (const digest of Object.values(reviewed)) expect(source.split(digest).length).toBe(2);
    }
  });

  it('an empty list proves as it always did, and reads no file', () => {
    for (const label of [
      'release: empty list',
      'intake service: empty list',
      'intake path: empty list',
    ]) {
      expect(row(label).seal, label).toBe('proved');
      expect(row(label).withdraw, label).toBe('proved');
      expect(row(label).sealReads).toEqual([]);
      expect(row(label).withdrawReads).toEqual([]);
    }
  });

  it('exactly the reviewed pair proves, in either order, and so does each drop-in alone', () => {
    for (const label of [
      'release: the reviewed pair',
      'release: the reviewed pair, other order',
      'release: bounded-restarts alone',
      'release: hygiene-write-paths alone',
    ]) {
      expect(row(label).seal, label).toBe('proved');
      expect(row(label).withdraw, label).toBe('proved');
    }
    // The bytes are really read, through each script's own no-follow reader.
    expect(row('release: the reviewed pair').sealReads).toEqual([BOUNDED, HYGIENE]);
    expect(row('release: the reviewed pair').withdrawReads).toEqual([BOUNDED, HYGIENE]);
    expect(row('release: bounded-restarts alone').sealReads).toEqual([BOUNDED]);
  });

  it.each([
    'release: an extra drop-in beside the pair',
    'release: an extra drop-in elsewhere',
    'release: only a foreign drop-in',
    'release: reviewed name in another directory',
    'release: a path listed twice',
    'release: the pair with one listed twice',
    'release: doubled separator',
    'release: trailing separator',
  ])('%s refuses, and no file is read for an unreviewed list', (label) => {
    expect(row(label).seal).toBe('refused');
    expect(row(label).withdraw).toBe('refused');
    expect(row(label).sealReads).toEqual([]);
    expect(row(label).withdrawReads).toEqual([]);
  });

  it.each([
    'release: bounded-restarts bytes altered',
    'release: hygiene bytes gain an ExecStart',
    'release: one trailing newline added',
    'release: the two bodies swapped',
    'release: empty file',
    'release: a symlink to the right bytes',
    'release: a listed file is missing',
    'release: the drop-in directory is missing',
    'release: a directory where the file should be',
    'release: a world-writable file with the right bytes',
    'release: not valid text',
    'release: the drop-in directory is a symlink',
  ])('%s refuses', (label) => {
    expect(row(label).seal).toBe('refused');
    expect(row(label).withdraw).toBe('refused');
  });

  it('an intake unit refuses every drop-in, the reviewed ones included', () => {
    for (const label of [
      'intake service: the reviewed pair',
      'intake service: bounded-restarts alone',
      'intake service: its own drop-in',
      'intake path: the reviewed pair',
    ]) {
      expect(row(label).seal, label).toBe('refused');
      expect(row(label).withdraw, label).toBe('refused');
      expect(row(label).sealReads, label).toEqual([]);
      expect(row(label).withdrawReads, label).toEqual([]);
    }
  });

  it('the two proofs agree on every case', () => {
    expect(Object.keys(outcome.cases).length).toBeGreaterThanOrEqual(31);
    for (const [label, result] of Object.entries(outcome.cases)) {
      expect(result.seal, `seal and withdrawal disagree on "${label}"`).toBe(result.withdraw);
    }
  });

  it('neither proof has a second way past the drop-in list', () => {
    // The only place either script reads DropInPaths back is its one rule.
    expect(SEAL.match(/value\['DropInPaths'\]/g)).toEqual(["value['DropInPaths']"]);
    expect(SEAL).toContain(
      "failed_routine_dropins_reviewed(prefix, extension, value['DropInPaths']))"
    );
    expect(WITHDRAW.match(/result\['DropInPaths'\]/g)).toEqual(["result['DropInPaths']"]);
    expect(WITHDRAW).toContain(
      "require(result['KillMode'] == 'control-group' and reviewed_release_dropins(unit, result['DropInPaths']))"
    );
    expect(SEAL).not.toContain("value['DropInPaths'] == ''");
    expect(WITHDRAW).not.toContain("result['DropInPaths'] == ''");
  });

  it('the historical observation of run 41349091113-1 still accepts only an empty list', () => {
    // failed_custody_unit grants no authority and may read only fixed systemd
    // metadata; it keeps the exact meaning its retained observations have.
    expect(READER).toContain("and d['DropInPaths'] == '')");
    expect(READER).not.toContain('RELEASE_V1_REVIEWED_DROPINS');
    expect(READER).not.toContain('bounded-restarts.conf');
  });
});
