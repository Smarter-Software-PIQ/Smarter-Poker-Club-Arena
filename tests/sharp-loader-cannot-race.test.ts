/**
 * Two jobs on one box may load sharp at the same moment (2026-09-03, carried
 * 2026-12-28 from #2795).
 *
 * When sharp cannot be imported, scripts/lib/sharp-loader.mjs installs it into
 * a temp folder. That was ONE fixed folder, so two installs wrote the same
 * node_modules and died with ENOTEMPTY (it failed the required CSS Beat check
 * on #2779). These cases run the loader itself, several processes at once,
 * with a stand-in `npm` that needs a folder of its own, as the real one does.
 */
import { spawn } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const FAKE_NPM = `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.NPM_CALLS, 'x');
if (process.env.NPM_FAILS) process.exit(1);
fs.mkdirSync('node_modules', { recursive: true });
fs.mkdirSync('node_modules/sharp'); // a second install in the same folder dies here
setTimeout(() => fs.writeFileSync('node_modules/sharp/index.js', 'module.exports = "sharp";'), 600);
`;

let home = '';
afterEach(() => rmSync(home, { recursive: true, force: true }));

function box() {
  // Outside the checkout, so import('sharp') cannot find the declared one.
  home = mkdtempSync(join(tmpdir(), 'sharp-race-'));
  cpSync(resolve(__dirname, '../scripts/lib/sharp-loader.mjs'), join(home, 'sharp-loader.mjs'));
  writeFileSync(join(home, 'npm'), FAKE_NPM);
  chmodSync(join(home, 'npm'), 0o755);
  writeFileSync(join(home, 'calls'), '');
}

function load(extra: Record<string, string> = {}): Promise<string> {
  const code = `import('${join(home, 'sharp-loader.mjs')}').then(async (m) => console.log('GOT ' + (await m.loadSharp())))`;
  const child = spawn(process.execPath, ['-e', code], {
    env: {
      PATH: `${home}:${dirname(process.execPath)}:${process.env.PATH}`,
      TMPDIR: home,
      NPM_CALLS: join(home, 'calls'),
      ...extra,
    },
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  return new Promise((done) => child.on('close', () => done(/GOT (.*)/.exec(out)?.[1] ?? out)));
}
const leftovers = () => readdirSync(home).filter((f) => f.includes('.staging.'));

describe('sharp-loader when several jobs share one temp folder', () => {
  it('every one of four cold loads at once gets sharp, and nothing is left behind', async () => {
    box();
    expect(await Promise.all([load(), load(), load(), load()])).toEqual(Array(4).fill('sharp'));
    expect(leftovers()).toEqual([]);
  }, 60_000);

  it('a later job uses what is there and does not install again', async () => {
    box();
    expect(await load()).toBe('sharp');
    expect(await load()).toBe('sharp');
    expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('x');
  }, 60_000);

  it('a failed install answers null and leaves nothing behind', async () => {
    box();
    expect(await load({ NPM_FAILS: '1' })).toBe('null');
    expect(leftovers()).toEqual([]);
  }, 60_000);
});
