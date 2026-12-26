/**
 * LAW: AN EMBED WITH TWO FOREIGN KEYS NAMES ONE, AND THE LIVE CHECK FAILS WHEN IT DOES NOT.
 *
 * club_members points at profiles twice: user_id (the member) and agent_id
 * (their agent). A select that embeds one in the other without naming the key
 * gets 300 PGRST201 and no rows. The club player search did, for every club,
 * and check-embed-relationships.mjs asked production that exact question after
 * every publish and read the 300 as a pass (it failed on 400 only).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const CHECK = join(ROOT, 'scripts/ci/check-embed-relationships.mjs');
let dir = '';
let server: Server | null = null;

afterEach(async () => {
  if (server) await new Promise((done) => server!.close(done));
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = '';
});

/** The real check, over one source file, against an API that answers `status`. */
async function check(status: number, body: unknown) {
  dir = mkdtempSync(join(tmpdir(), 'embed-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(
    join(dir, 'src/x.ts'),
    "db.from('profiles').select('id, club_members!inner(club_id)');\n"
  );
  server = createServer((_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(process.execPath, [CHECK], {
      cwd: dir,
      env: {
        ...process.env,
        SUPABASE_URL: `http://127.0.0.1:${port}`,
        SUPABASE_SERVICE_ROLE_KEY: 'fixture',
      },
    });
    let out = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (out += chunk));
    child.on('close', (code) => done({ code, out }));
  });
}

describe('an embed with two foreign keys names one', () => {
  it.each([
    [300, 'PGRST201', 1],
    [400, 'PGRST200', 1],
    [200, 'every embed resolves', 0],
    [503, 'UNVERIFIED by this run', 0],
  ])('the live check answers %i with "%s" and exit %i', async (status, says, code) => {
    const answer = await check(status, { code: says, message: 'refused' });
    expect(answer.out).toContain(says);
    expect(answer.code).toBe(code);
  });

  it('no client source embeds members and profiles without naming the key', () => {
    const files = execFileSync('git', ['grep', '-lE', 'club_members|profiles', '--', 'src'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .split('\n')
      .filter((file) => /\.tsx?$/.test(file) && !/\.(test|spec)\./.test(file));
    expect(files.length).toBeGreaterThan(20);
    const unnamed: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(ROOT, file), 'utf8');
      for (const m of text.matchAll(
        /\.from\(\s*['"`](profiles|club_members)['"`]\s*\)\s*\.select\(\s*(['"`])([\s\S]*?)\2/g
      )) {
        const other = m[1] === 'profiles' ? 'club_members' : 'profiles';
        for (const e of m[3].matchAll(new RegExp(`\\b${other}((?:![a-z_]+)*)\\s*\\(`, 'g')))
          if (!/!(?!inner\b|left\b)[a-z_]+/.test(e[1]))
            unnamed.push(`${file}: ${m[1]} embeds ${other}`);
      }
    }
    expect(unnamed).toEqual([]);
  });
});
