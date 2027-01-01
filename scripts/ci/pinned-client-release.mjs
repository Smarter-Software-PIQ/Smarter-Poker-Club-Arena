#!/usr/bin/env node
/**
 * Save the client release a browser run certifies, and judge whether the run
 * really stayed on it. tests/e2e/support/pinnedClientRelease.ts has the reason.
 *
 *   capture <dir> <sha>   save the document and stamp of the release now served
 *   held    <dir> <sha>   0: every arena document came from that release
 *
 * Exit codes: 0 done or held, 1 usage or a damaged pin, 3 could not capture, or
 * not held. The caller then keeps following the public address, and a publish
 * that lands mid-run is the non-verdict it always was.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readBuildInfoSha } from './production-e2e-provenance.mjs';

export const ORIGIN = 'https://ca-static.smarter.poker';
export const PUBLIC = 'https://smarter.poker/hub/club-arena';
const SHA = /^[0-9a-f]{40}$/;
const NOT_HELD = 3;
const digest = (text) => createHash('sha256').update(text).digest('hex');

async function readText(url) {
  const response = await fetch(url, {
    headers: { 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

/** The document is read between two reads of the stamp, so it is that release's. */
export async function captureRelease(expected, read = readText) {
  if (!SHA.test(expected || '')) throw new Error('A full release SHA is required.');
  const nonce = Date.now();
  const before = await read(`${ORIGIN}/build-info.json?pin=${nonce}`);
  const html = await read(`${ORIGIN}/index.html?pin=${nonce}`);
  const after = await read(`${ORIGIN}/build-info.json?pin=${nonce}b`);
  if (readBuildInfoSha(before) !== expected || readBuildInfoSha(after) !== expected)
    throw new Error(`production no longer serves ${expected}`);
  if (!html.includes('/hub/club-arena/assets/') || !html.includes('id="root"'))
    throw new Error('the origin document is not the arena page');
  return { html, stamp: after };
}

/** Pure: does the record prove one release for the whole run? */
export function judgeDocuments(log) {
  const lines = String(log).split('\n').filter(Boolean);
  const escaped = lines.filter((line) => line !== 'pinned');
  if (escaped.length) return { held: false, reason: `${escaped.length} not pinned: ${escaped[0]}` };
  if (!lines.length) return { held: false, reason: 'no pinned document was opened' };
  return { held: true, reason: `${lines.length} documents, all from the pinned release` };
}

export function readHeld(dir, expected) {
  const receipt = JSON.parse(readFileSync(join(dir, 'pin.json'), 'utf8'));
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  const stamp = readFileSync(join(dir, 'build-info.json'), 'utf8');
  if (receipt.sha !== expected || readBuildInfoSha(stamp) !== expected)
    throw new Error(`The pin is not for ${expected}.`);
  if (receipt.html !== digest(html)) throw new Error('The pinned document changed.');
  const log = join(dir, 'documents.log');
  return judgeDocuments(existsSync(log) ? readFileSync(log, 'utf8') : '');
}

async function main([command, dir, expected]) {
  if (!dir || !SHA.test(expected || '') || !['capture', 'held'].includes(command)) {
    console.error('Usage: pinned-client-release.mjs capture|held <dir> <release-sha>');
    return 1;
  }
  if (command === 'held') {
    if (!existsSync(join(dir, 'pin.json'))) {
      console.log('not held: this run was not pinned');
      return NOT_HELD;
    }
    const { held, reason } = readHeld(dir, expected);
    console.log(`${held ? 'held' : 'not held'}: ${reason}`);
    return held ? 0 : NOT_HELD;
  }
  try {
    const { html, stamp } = await captureRelease(expected);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'index.html'), html);
    writeFileSync(join(dir, 'build-info.json'), stamp);
    writeFileSync(join(dir, 'pin.json'), JSON.stringify({ sha: expected, html: digest(html) }));
    console.log(`pinned ${expected}`);
    return 0;
  } catch (error) {
    console.log(`not pinned: ${error.message}`);
    return NOT_HELD;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error.message);
      process.exit(1);
    }
  );
}
