/**
 * LAW: A REPLAY WRITES ITS LINES AS IT MAKES THEM (2026-12-25, PLO lead-26 worker identity44).
 * A grade's control replay (111,599 nodes) died of an 8 GB heap because the script held every output line until the
 * end. (1) The file is byte for byte the meta line, then every line in order. (2) 320 MB of lines pass through a process
 * with a 96 MB heap; the same lines kept in an array do not. (3) The script hands each line to the file.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { ReplayLineFile } from './ReplayLineFile.js';

const SERVER = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'replay-lines-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function small(code: string): ReturnType<typeof spawnSync> {
  return spawnSync(
    process.execPath,
    ['--max-old-space-size=96', '--import', 'tsx', '--input-type=module', '-e', code],
    { cwd: SERVER, encoding: 'utf8', timeout: 110_000 }
  );
}
const LINE = "{ n: i, text: String(i).padStart(8, '0').repeat(5000) }";

describe('LAW: a replay writes its lines as it makes them', () => {
  it('the file is the meta line and then every line, in order, and nothing is left beside it', async () => {
    const out = join(dir, 'a.jsonl');
    const lines = Array.from({ length: 5000 }, (_, i) => ({ i, s: 'é"\n'.repeat(i % 900) }));
    const f = new ReplayLineFile(out);
    for (const l of lines) f.add(l);
    expect(f.lines).toBe(5000);
    await f.finish({ memory: 'on' });
    expect(readFileSync(out, 'utf8')).toBe(
      [{ meta: { memory: 'on' } }, ...lines].map((l) => `${JSON.stringify(l)}\n`).join('')
    );
    expect(readdirSync(dir)).toEqual(['a.jsonl']);
  });

  it('320 MB of lines fit through a 96 MB heap; kept in an array they do not', () => {
    const out = join(dir, 'b.jsonl');
    const written = small(
      `const { ReplayLineFile } = await import('./src/benchmark/ReplayLineFile.js');
       const f = new ReplayLineFile(${JSON.stringify(out)});
       for (let i = 0; i < 8000; i++) f.add(${LINE});
       await f.finish({}); console.log('done', f.lines);`
    );
    expect(written.stdout, String(written.stderr).slice(-600)).toContain('done 8000');
    expect(statSync(out).size).toBeGreaterThan(320_000_000);
    const kept = small(
      `const lines = []; for (let i = 0; i < 8000; i++) lines.push(JSON.stringify(${LINE})); console.log('done', lines.length);`
    );
    expect(kept.stdout).not.toContain('done');
  }, 240_000);

  it('the replay script gives each line to the file and keeps none', () => {
    const src = readFileSync(join(SERVER, 'scripts/horse-memory-replay.ts'), 'utf8');
    expect(src).toContain('onLine: (line) => out.add(line)');
    expect(src).not.toMatch(/lines\.push|const lines/);
  });
});
