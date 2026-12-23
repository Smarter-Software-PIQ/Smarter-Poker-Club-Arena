import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const BASE = join(ROOT, 'infra/security/hetzner-host-hardening');

describe('Hetzner host hardening authoritative source (ca-engine & ca-backup)', () => {
  it('all systemd hardening drop-ins declare NoNewPrivileges, ProtectSystem, ProtectHome, and PrivateTmp', () => {
    const dir = join(BASE, 'systemd');
    const files = readdirSync(dir).filter((f) => f.endsWith('.conf'));
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const file of files) {
      const content = readFileSync(join(dir, file), 'utf8');
      expect(content, file).toContain('[Service]');
      expect(content, file).toContain('NoNewPrivileges=true');
      expect(content, file).toMatch(/ProtectSystem=(full|strict)/);
      expect(content, file).toContain('ProtectHome=true');
      expect(content, file).toContain('PrivateTmp=true');
    }
  });

  it('a strict sandbox still lets each collector write the gauges it exists to write', () => {
    for (const [unit, script] of [
      ['club-arena-money-health', 'collect-monitoring-health.sh'],
      ['club-arena-verify', 'verify-recovery-stack.sh'],
    ]) {
      const dir = /TEXTFILE_DIR:-([^}]+)\}/.exec(
        readFileSync(join(ROOT, 'server/scripts', script), 'utf8')
      )![1];
      const dropIn = readFileSync(join(BASE, 'systemd', `${unit}-hardening.conf`), 'utf8');
      const writable = /^ReadWritePaths=(.*)$/m.exec(dropIn)![1].split(' ');
      expect(writable, unit).toContain(dir);
    }
  });

  it('firewall scripts fail closed, pass bash -n, default to dry-run, and enforce loopback binds', () => {
    const dir = join(BASE, 'firewall');
    const scripts = readdirSync(dir).filter((f) => f.endsWith('.sh'));
    expect(scripts).toContain('ca-engine-egress.ufw.sh');
    expect(scripts).toContain('ca-backup-firewall.ufw.sh');

    for (const script of scripts) {
      const full = join(dir, script);
      const src = readFileSync(full, 'utf8');
      expect(src, script).toContain('set -euo pipefail');
      expect(src, script).toContain('ufw default deny incoming');
      expect(src, script).toContain('ufw default deny outgoing');
      expect(src, script).toContain('127.0.0.1:');

      const syntax = spawnSync('bash', ['-n', full], { encoding: 'utf8' });
      expect(syntax.status, `${script} bash -n: ${syntax.stderr}`).toBe(0);

      const dryRun = spawnSync('bash', [full, '--dry-run'], { encoding: 'utf8' });
      expect(dryRun.status, `${script} --dry-run: ${dryRun.stderr}`).toBe(0);
      expect(dryRun.stdout).toContain('[dry-run] ufw default deny incoming');
      expect(dryRun.stdout).toContain('[dry-run] ufw default deny outgoing');
    }
  });

  it('README documents both hosts and loopback remediation baseline', () => {
    const readme = readFileSync(join(BASE, 'README.md'), 'utf8');
    expect(readme).toContain('ca-engine');
    expect(readme).toContain('ca-backup');
    expect(readme).toContain('127.0.0.1:8080:8080');
    expect(readme).toContain('127.0.0.1:54321:54321');
    expect(readme).toContain('127.0.0.1:54322:54322');
  });
});
