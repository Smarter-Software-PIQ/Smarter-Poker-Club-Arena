/**
 * LAW - THE AGENTS' CREDENTIALS ARE CHECKED DAILY AND THE ALERT IS CLASSIFIED (2026-12-11)
 *
 * On 2026-12-10 the primary .env's SUPABASE_SERVICE_ROLE_KEY was refused by
 * Supabase (401) and nothing noticed. The ops heartbeat now runs
 * operations/ops-mac/env_credentials.py once per Chicago day and raises
 * HostEnvCredentialRejected; migration 20261211143825 classifies it as
 * security_access so it never lands in `unclassified`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const HEARTBEAT = readFileSync(join(ROOT, 'operations/ops-mac/heartbeat.sh'), 'utf8');
const SETUP = readFileSync(join(ROOT, 'operations/ops-mac/setup.sh'), 'utf8');
const CHECK = readFileSync(join(ROOT, 'operations/ops-mac/env_credentials.py'), 'utf8');
const MIG = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261211143825_host_env_credential_rejected_is_a_security_incident.sql'
  ),
  'utf8'
);

describe('the agents credentials are checked daily (2026-12-11)', () => {
  it('the heartbeat runs the check once per Chicago day and raises or resolves per variable', () => {
    expect(HEARTBEAT).toContain('env_credentials.py');
    expect(HEARTBEAT).toMatch(/TZ=America\/Chicago date \+%Y%m%d/);
    expect(HEARTBEAT).toContain("'HostEnvCredentialRejected', 'firing', 'warning'");
    expect(HEARTBEAT).toMatch(/rejected\|missing\)/);
    expect(HEARTBEAT).toMatch(/AND alertname = 'HostEnvCredentialRejected' AND status = 'firing'/);
  });

  it('installs the checker with the other ops files', () => {
    expect(SETUP).toContain('cp $SRC/env_credentials.py $O/');
  });

  it('only ever sends a key to the production project and never prints one', () => {
    expect(CHECK).toContain("PROJECT_URL = 'https://kuklfnapbkmacvwxktbh.supabase.co'");
    expect(CHECK).toMatch(/result\['url_ok'\] = url == PROJECT_URL/);
    expect(CHECK).not.toMatch(/print\([^)]*key/i);
  });

  it('classifies the alert as a security_access warning incident', () => {
    expect(MIG).toContain("SELECT 100, '%', 'HostEnvCredentialRejected', '%', 'security_access',");
    expect(MIG).toMatch(/^-- @live-proof: .*incident_class = 'security_access'/m);
  });
});
