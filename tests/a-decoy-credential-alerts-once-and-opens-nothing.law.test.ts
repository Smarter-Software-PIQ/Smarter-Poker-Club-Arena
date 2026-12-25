/**
 * A DECOY CREDENTIAL ALERTS ONCE AND OPENS NOTHING (2026-12-11, security swarm
 * item 1). Migration 20261211234233; native proof
 * tests/sql/security-decoys-2026-12-11/run.sh (one alert per source per hour,
 * flood cap, authority, no raw address); engine wiring
 * server/src/security/decoyCredentials*.test.ts.
 *
 * Pins: the registry functions are service-role only; the migration carries no
 * decoy value or fingerprint (which values are decoys lives only in the
 * database); every engine refusal path that can see a credential reports it
 * and still refuses; CI runs the native proof.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const FILE = '20261211234233_a_decoy_credential_alerts_once_and_opens_nothing.sql';
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const sql = read(`supabase/migrations/${FILE}`);

describe('a decoy credential alerts once and opens nothing', () => {
  it('every registry function is service-role only', () => {
    for (const sig of [
      'fn_security_decoy_fingerprints()',
      'fn_security_decoy_register(text, text, text)',
      'fn_security_decoy_record_use(text, text, text, text, text)',
    ]) {
      expect(sql).toContain(
        `REVOKE ALL ON FUNCTION public.${sig} FROM PUBLIC, anon, authenticated;`
      );
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION public.${sig} TO service_role;`);
    }
    expect(sql).not.toMatch(/GRANT[^;]*TO[^;]*\b(anon|authenticated)\b/i);
    for (const t of [
      'security_decoy_credentials',
      'security_decoy_uses',
      'security_decoy_settings',
    ]) {
      expect(sql).toContain(
        `REVOKE ALL ON smarter_private.${t} FROM PUBLIC, anon, authenticated, service_role;`
      );
    }
  });

  it('the migration names no decoy: no literal fingerprint or key-shaped value', () => {
    const code = sql.replace(/--.*$/gm, '');
    expect(code).not.toMatch(/'[0-9a-f]{64}'/);
    expect(code).not.toMatch(/'[A-Za-z0-9_-]{40,}'/);
  });

  it('one alert per source per hour is a unique key, not a convention', () => {
    expect(sql).toMatch(/UNIQUE \(address_hash, hour_bucket\)/);
    expect(sql).toMatch(/fn_record_operational_alert\(/);
    expect(sql).toContain("'target_task_id', '01a09b86-5ba8-7290-8657-1041f13dd3ca'");
  });

  it('the engine reports a refused credential on every refusal path and still refuses', () => {
    const router = read('server/src/router.ts');
    expect(router).toMatch(
      /const ok = timingSafeEqual\(offered, expected\);\s*\/\/[^\n]*\n[^\n]*\n\s*if \(!ok\) \{\s*noteRefusedCredential\(/
    );
    expect(router).toMatch(/noteRefusedCredential\([\s\S]{0,300}\}\);\s*\}\s*return ok;/);
    const auth = read('server/src/http/auth.ts');
    expect(auth).toMatch(
      /if \(!identity\) \{[\s\S]{0,300}noteRefusedCredential\([\s\S]{0,300}return null;\s*\}/
    );
    const ws = read('server/src/transport/EngineWebSocketServer.ts');
    expect(ws).toMatch(
      /if \(denial \|\| !auth\?\.userId\) \{\s*\/\/[^\n]*\n\s*noteRefusedCredential\(token,/
    );
  });

  it('the native proof installs this file and CI runs it', () => {
    expect(read('tests/sql/security-decoys-2026-12-11/run.sh')).toContain(FILE);
    expect(read('.github/workflows/a-decoy-credential-alerts-once.yml')).toContain(
      'bash tests/sql/security-decoys-2026-12-11/run.sh'
    );
  });
});
