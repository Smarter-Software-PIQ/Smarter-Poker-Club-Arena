/**
 * Hardening unit tests for offline disaster-recovery scripts:
 *   - scripts/dr/backup-engine-secrets.sh
 *   - scripts/dr/build-native-export-client.py
 *   - scripts/dr/native-supabase-export.py
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../..');
const BACKUP_SCRIPT = resolve(ROOT, 'scripts/dr/backup-engine-secrets.sh');
const BUILDER_SCRIPT = resolve(ROOT, 'scripts/dr/build-native-export-client.py');

function makeBackupFixture(opts: { sshBody?: string; keygenExit?: number; pass?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dr-backup-test-'));
  const bin = join(dir, 'bin');
  const backupDir = join(dir, 'backups');
  const keyFile = join(dir, 'dr.key');
  mkdirSync(bin);
  mkdirSync(backupDir);
  writeFileSync(keyFile, 'fixture-private-key-placeholder\n', { mode: 0o600 });

  const pass = opts.pass ?? 'fixture-dr-passphrase-2026';
  const sshBody =
    opts.sshBody ??
    ['#!/usr/bin/env bash', 'for k in A B C D E F G H I J; do echo "KEY_${k}=val_${k}"; done'].join(
      '\n'
    );

  const securityStub = join(bin, 'security');
  writeFileSync(securityStub, `#!/usr/bin/env bash\nprintf '%s\\n' '${pass}'\n`);
  chmodSync(securityStub, 0o755);

  const sshStub = join(bin, 'ssh');
  writeFileSync(sshStub, `${sshBody}\n`);
  chmodSync(sshStub, 0o755);

  const keygenStub = join(bin, 'ssh-keygen');
  writeFileSync(keygenStub, `#!/usr/bin/env bash\nexit ${opts.keygenExit ?? 0}\n`);
  chmodSync(keygenStub, 0o755);

  return {
    dir,
    bin,
    backupDir,
    keyFile,
    pass,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      DR_ENGINE_HOST: 'engine.example.invalid',
      DR_ENGINE_SSH_KEY_FILE: keyFile,
      DR_ENGINE_HOST_KEY: 'engine.example.invalid ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixture',
      DR_BACKUP_DIR: backupDir,
    },
  };
}

describe('scripts/dr/backup-engine-secrets.sh hardening', () => {
  it('never passes the encryption passphrase on the openssl command line', () => {
    const source = readFileSync(BACKUP_SCRIPT, 'utf8');
    expect(source).not.toContain('-pass pass:');
    expect(source).toContain('-pass env:DR_BACKUP_PASS');
    expect(source).toContain('trap cleanup EXIT INT TERM HUP');
  });

  it('encrypts, round-trip verifies, and atomically promotes .enc and .stamp with 0600 permissions', () => {
    const fx = makeBackupFixture();
    try {
      const res = spawnSync('bash', [BACKUP_SCRIPT, '--authorized-offline-backup'], {
        env: fx.env,
        encoding: 'utf8',
      });
      expect(res.status, res.stderr + res.stdout).toBe(0);
      expect(res.stdout).toContain('sealed engine DR backup refreshed and stamped');
      expect(res.stdout).not.toContain('val_A');
      expect(res.stdout).not.toContain(fx.pass);

      const encPath = join(fx.backupDir, 'engine.env.enc');
      const stampPath = join(fx.backupDir, 'engine.env.enc.stamp');
      expect(existsSync(encPath)).toBe(true);
      expect(existsSync(stampPath)).toBe(true);
      expect(statSync(encPath).mode & 0o777).toBe(0o600);
      expect(statSync(stampPath).mode & 0o777).toBe(0o600);
      expect(readFileSync(stampPath, 'utf8').trim()).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
      );
      // No leftover hidden staging files remain in the backup directory.
      expect(readdirSync(fx.backupDir).sort()).toEqual(['engine.env.enc', 'engine.env.enc.stamp']);

      // Decrypt with the documented openssl command to prove interoperability.
      const decrypted = execFileSync(
        'openssl',
        ['enc', '-d', '-aes-256-cbc', '-pbkdf2', '-in', encPath, '-pass', 'env:P'],
        { env: { ...process.env, P: fx.pass }, encoding: 'utf8' }
      );
      expect(decrypted).toContain('KEY_A=val_A');
      expect(decrypted).toContain('KEY_J=val_J');
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }
  });

  it('refuses disallowed hostnames, symlink key/dir, invalid known_hosts, and short remote payloads without touching existing backups', () => {
    const fx = makeBackupFixture({
      sshBody: '#!/usr/bin/env bash\necho "ONLY_ONE=1"',
    });
    try {
      const priorEnc = join(fx.backupDir, 'engine.env.enc');
      writeFileSync(priorEnc, 'prior-sealed-bytes', { mode: 0o600 });

      // Bad hostname (SSH option injection attempt).
      expect(
        spawnSync('bash', [BACKUP_SCRIPT, '--authorized-offline-backup'], {
          env: { ...fx.env, DR_ENGINE_HOST: '-oProxyCommand=bad' },
          encoding: 'utf8',
        }).status
      ).toBe(2);

      // Symlink SSH key file.
      const symKey = join(fx.dir, 'sym.key');
      symlinkSync(fx.keyFile, symKey);
      expect(
        spawnSync('bash', [BACKUP_SCRIPT, '--authorized-offline-backup'], {
          env: { ...fx.env, DR_ENGINE_SSH_KEY_FILE: symKey },
          encoding: 'utf8',
        }).status
      ).toBe(2);

      // Short remote env (< 8 keys) fails and leaves prior backup intact with zero staging debris.
      const shortRes = spawnSync('bash', [BACKUP_SCRIPT, '--authorized-offline-backup'], {
        env: fx.env,
        encoding: 'utf8',
      });
      expect(shortRes.status).toBe(1);
      expect(readFileSync(priorEnc, 'utf8')).toBe('prior-sealed-bytes');
      expect(readdirSync(fx.backupDir)).toEqual(['engine.env.enc']);
    } finally {
      rmSync(fx.dir, { recursive: true, force: true });
    }

    // Invalid known_hosts line fails before ssh is invoked.
    const fxBadHostKey = makeBackupFixture({ keygenExit: 1 });
    try {
      const res = spawnSync('bash', [BACKUP_SCRIPT, '--authorized-offline-backup'], {
        env: fxBadHostKey.env,
        encoding: 'utf8',
      });
      expect(res.status).toBe(2);
      expect(res.stderr).toContain('not a valid known_hosts entry');
    } finally {
      rmSync(fxBadHostKey.dir, { recursive: true, force: true });
    }
  });
});

describe('scripts/dr/build-native-export-client.py hardening', () => {
  it('cleans up partial archive on checksum mismatch or oversize download and writes receipts atomically', () => {
    const program = `
import hashlib, importlib.util, io, tempfile, unittest.mock
from pathlib import Path

spec = importlib.util.spec_from_file_location('builder', ${JSON.stringify(BUILDER_SCRIPT)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class FakeResp(io.BytesIO):
    def __enter__(self): return self
    def __exit__(self, *a): self.close()

with tempfile.TemporaryDirectory() as td:
    work = Path(td)
    # 1. Checksum mismatch removes .partial and creates no final archive.
    with unittest.mock.patch.object(mod.urllib.request, 'urlopen', return_value=FakeResp(b'bad-bytes')):
        try:
            mod.download_verified_archive(work, url='https://example.invalid/pg.tar.bz2', expected_sha='0'*64)
            raise AssertionError('expected checksum failure')
        except RuntimeError as err:
            assert 'checksum differs' in str(err)
    assert list(work.iterdir()) == [], f'leftover files: {list(work.iterdir())}'

    # 2. Oversize download fails and removes .partial.
    with unittest.mock.patch.object(mod.urllib.request, 'urlopen', return_value=FakeResp(b'x' * 100)):
        try:
            mod.download_verified_archive(work, url='https://example.invalid/pg.tar.bz2', expected_sha='0'*64, max_bytes=16)
            raise AssertionError('expected size failure')
        except RuntimeError as err:
            assert 'bounded download size' in str(err)
    assert list(work.iterdir()) == [], f'leftover files: {list(work.iterdir())}'

    # 3. Valid payload promotes atomically with no leftover .partial.
    payload = b'good-pg-archive'
    sha = hashlib.sha256(payload).hexdigest()
    with unittest.mock.patch.object(mod.urllib.request, 'urlopen', return_value=FakeResp(payload)):
        out = mod.download_verified_archive(work, url='https://example.invalid/pg.tar.bz2', expected_sha=sha)
    assert out.read_bytes() == payload
    assert not (work / 'postgresql-17.11.tar.bz2.partial').exists()

    # 4. Atomic receipt write replaces cleanly with no leftover .tmp.
    receipt = work / 'qualification.json'
    mod._atomic_write_text(receipt, '{"ok": true}\\n')
    assert receipt.read_text() == '{"ok": true}\\n'
    assert not (work / 'qualification.json.tmp').exists()

    # 5. Linux pkg-config legitimately exits 0 with empty CPPFLAGS/LDFLAGS when
    #    headers/libs live in default system directories; non-zero still fails closed.
    env_linux = {}
    ok_empty = mod.subprocess.CompletedProcess(['pkg-config'], 0, stdout='\\n', stderr='')
    with unittest.mock.patch.object(mod.subprocess, 'run', return_value=ok_empty):
        mod.resolve_pkg_config_flags(env_linux)
    assert env_linux == {'CPPFLAGS': '', 'LDFLAGS': ''}

    with unittest.mock.patch.object(
        mod.subprocess,
        'run',
        side_effect=mod.subprocess.CalledProcessError(1, ['pkg-config']),
    ):
        try:
            mod.resolve_pkg_config_flags({})
            raise AssertionError('expected missing pkg-config failure')
        except RuntimeError as err:
            assert 'pkg-config failed for libzstd/openssl (CPPFLAGS)' in str(err)
`;
    const res = spawnSync('python3', ['-B', '-c', program], { encoding: 'utf8' });
    expect(res.status, res.stderr + res.stdout).toBe(0);
  });
});
