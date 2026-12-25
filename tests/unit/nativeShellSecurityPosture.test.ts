/**
 * The native shell's security posture (security review 2026-12-10, lane W3-D).
 *
 *  - Android never backs up or device-transfers app data: the player's
 *    session tokens live in webview localStorage and in the SharedPreferences
 *    mirror (src/lib/native/sessionMirror.ts). With allowBackup="true" a
 *    restored backup was a live signed-in session on another device.
 *  - The webview loads only the bundled app: no remote server.url, no
 *    allowNavigation list, no mixed content, no cleartext, and remote
 *    debugging is never forced on for release builds.
 *  - No secret ships in the binary: the only Supabase key a client build reads
 *    is the public anon key, and no service-role key, private key or service
 *    account file is committed under the native projects.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';

const root = resolve(__dirname, '../../');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  const abs = resolve(root, dir);
  if (!existsSync(abs)) return out;
  for (const name of readdirSync(abs)) {
    if (name === 'build' || name === '.gradle' || name === 'node_modules' || name === 'Pods')
      continue;
    const p = join(abs, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(relative(root, p), out);
    else if (st.size < 2_000_000) out.push(relative(root, p));
  }
  return out;
}

describe('Android: app data never leaves the device through backup', () => {
  const manifest = () => read('android/app/src/main/AndroidManifest.xml');

  it('turns backup off and points both rule files at an exclude-everything policy', () => {
    const m = manifest();
    expect(m).toContain('android:allowBackup="false"');
    expect(m).not.toContain('android:allowBackup="true"');
    expect(m).toContain('android:fullBackupContent="@xml/backup_rules"');
    expect(m).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');

    const rules = read('android/app/src/main/res/xml/data_extraction_rules.xml');
    for (const section of ['cloud-backup', 'device-transfer']) {
      const body = new RegExp(`<${section}>([\\s\\S]*?)</${section}>`).exec(rules)?.[1] ?? '';
      for (const domain of ['root', 'file', 'database', 'sharedpref', 'external']) {
        expect(body, `${section} ${domain}`).toContain(`<exclude domain="${domain}" path="." />`);
      }
      expect(body).not.toContain('<include');
    }
    const legacy = read('android/app/src/main/res/xml/backup_rules.xml');
    expect(legacy).toContain('<exclude domain="sharedpref" path="." />');
    expect(legacy).not.toContain('<include');
  });

  it('verifies the https app link and keeps it to the Club Arena path', () => {
    const m = manifest();
    expect(m).toMatch(
      /<intent-filter android:autoVerify="true">[\s\S]*?android:scheme="https" android:host="smarter.poker" android:pathPrefix="\/hub\/club-arena"/
    );
    // no cleartext http app link and no wildcard host
    expect(m).not.toMatch(/android:scheme="http"/);
    expect(m).not.toMatch(/android:host="\*/);
    expect(m).not.toContain('usesCleartextTraffic="true"');
  });
});

describe('the webview loads only the bundled app', () => {
  it('capacitor.config.ts sets no remote server, navigation list or mixed content', () => {
    const c = read('capacitor.config.ts');
    expect(c).not.toMatch(/\burl\s*:/); // server.url would load a remote origin
    expect(c).not.toMatch(/allowNavigation/);
    expect(c).not.toMatch(/cleartext\s*:\s*true/);
    expect(c).toContain('allowMixedContent: false');
    expect(c).not.toMatch(/webContentsDebuggingEnabled\s*:\s*true/);
    expect(c).toContain("androidScheme: 'https'");
  });

  it('iOS keeps App Transport Security on', () => {
    const p = read('ios/App/App/Info.plist');
    expect(p).not.toContain('NSAllowsArbitraryLoads');
    expect(p).not.toContain('NSExceptionAllowsInsecureHTTPLoads');
  });
});

describe('no secret is bundled into the app', () => {
  it('the client reads only public VITE_ keys (never a service, secret or private key)', () => {
    const offenders: string[] = [];
    for (const f of walk('src')) {
      if (!/\.(ts|tsx|js|jsx|mjs)$/.test(f)) continue;
      const t = read(f);
      for (const m of t.matchAll(/import\.meta\.env\.(VITE_[A-Z0-9_]+)/g)) {
        if (/SERVICE|SECRET|PRIVATE_KEY|ROLE_KEY|PASSWORD|TOKEN/.test(m[1])) {
          offenders.push(`${f}: ${m[1]}`);
        }
      }
      if (/sb_secret_[A-Za-z0-9]/.test(t) || /SUPABASE_SERVICE_ROLE_KEY/.test(t)) {
        offenders.push(`${f}: service key reference`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the native projects carry no private key, service account or literal JWT', () => {
    const offenders: string[] = [];
    for (const f of [...walk('android'), ...walk('ios'), 'capacitor.config.ts']) {
      if (/\.(png|jpg|jpeg|webp|jar|ttf|otf|gif|ico)$/i.test(f)) continue;
      const t = read(f);
      if (/-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/.test(t)) offenders.push(`${f}: private key`);
      if (/"type"\s*:\s*"service_account"/.test(t)) offenders.push(`${f}: service account`);
      if (/"private_key"\s*:/.test(t)) offenders.push(`${f}: private_key field`);
      if (/\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./.test(t)) offenders.push(`${f}: JWT`);
      if (/sb_secret_[A-Za-z0-9]/.test(t)) offenders.push(`${f}: Supabase secret key`);
    }
    for (const f of walk('android').concat(walk('ios'))) {
      if (/\.(jks|keystore|p12|p8|mobileprovision)$/i.test(f))
        offenders.push(`${f}: signing material`);
    }
    expect(offenders).toEqual([]);
  });
});
