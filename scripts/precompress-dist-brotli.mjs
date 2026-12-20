#!/usr/bin/env node
/**
 * precompress-dist-brotli.mjs - Build-time static Brotli (.br Q11) sidecars
 *
 * Pre-compresses immutable content-hashed text assets under `dist/assets/*.{js,css,svg}`
 * using Node's built-in `node:zlib` `brotliCompressSync` at quality 11 (`BROTLI_MODE_TEXT`).
 *
 * Safety & immutability invariants:
 * 1. Operates ONLY on direct regular files in `<dist>/assets/` carrying a content-hash
 *    suffix (`-<hash>(-v<N>)?.{js,css,svg}`). Never touches mutable root files such as
 *    `index.html`, `build-info.json`, `ca-provenance.json`, `sw-bus.js`, `manifest.json`,
 *    or unhashed assets under subdirectories.
 * 2. Skips files smaller than 1,024 bytes (`MIN_BROTLI_BYTES`) and writes `<file>.br`
 *    only when `compressed.length < raw.length`.
 * 3. Deterministic RFC 7932 output guarantees identical `.br` bytes for identical input
 *    chunks, preserving `assert_additive_pool_has_no_collision` on `ca-static.smarter.poker`.
 * 4. Skips Capacitor native app builds (`VITE_NATIVE === '1'`) when invoked as a CLI step
 *    so mobile OTA bundles never carry unused HTTP sidecar files.
 */

import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib';

export const MIN_BROTLI_BYTES = 1024;

/**
 * Matches direct content-hashed text chunks/assets emitted into `dist/assets/`:
 * e.g. `index-AbCdEf12-v6.js`, `diamond-test.index-AbCdEf12-v6.css`, `chunk-1a2b3c4d.svg`.
 * Deliberately rejects unhashed filenames (`plain.js`, `fonts.css`, `sw-bus.js`) and `.br`/`.map`.
 */
export const IMMUTABLE_HASHED_TEXT_ASSET_RE = /-[A-Za-z0-9_-]{6,}(?:-v\d+)?\.(?:js|css|svg)$/i;

const DIRECT =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function isEligibleImmutableTextAsset(fileName) {
  if (typeof fileName !== 'string' || fileName.includes('/') || fileName.includes('\\')) {
    return false;
  }
  if (fileName.endsWith('.br') || fileName.endsWith('.gz') || fileName.endsWith('.map')) {
    return false;
  }
  return IMMUTABLE_HASHED_TEXT_ASSET_RE.test(fileName);
}

/**
 * Pre-compresses eligible immutable text assets under `<distDir>/assets/`.
 *
 * @param {string} [distDir]
 * @param {{ minBytes?: number, quiet?: boolean }} [options]
 */
export function precompressDistBrotli(distDir, options = {}) {
  const resolvedDist = distDir
    ? path.resolve(distDir)
    : path.resolve(ROOT, process.env.CA_DIST || 'dist');
  const assetsDir = path.join(resolvedDist, 'assets');
  const minBytes = options.minBytes ?? MIN_BROTLI_BYTES;
  const quiet = Boolean(options.quiet);

  const summary = {
    distDir: resolvedDist,
    assetsDir,
    compressedCount: 0,
    skippedSmall: 0,
    skippedNoGain: 0,
    skippedNonHashed: 0,
    rawBytes: 0,
    brotliBytes: 0,
    files: [],
  };

  if (!existsSync(assetsDir) || !statSync(assetsDir).isDirectory()) {
    if (!quiet) {
      console.warn(`[brotli] no assets directory at ${assetsDir} - skipping`);
    }
    return summary;
  }

  const entries = readdirSync(assetsDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    const name = entry.name;
    if (name.endsWith('.br') || name.endsWith('.gz') || name.endsWith('.map')) continue;

    if (!isEligibleImmutableTextAsset(name)) {
      summary.skippedNonHashed++;
      continue;
    }

    const fullPath = path.join(assetsDir, name);
    const raw = readFileSync(fullPath);
    if (raw.length < minBytes) {
      summary.skippedSmall++;
      continue;
    }

    const compressed = brotliCompressSync(raw, {
      params: {
        [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
        [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.length,
      },
    });

    const outPath = `${fullPath}.br`;
    if (compressed.length >= raw.length) {
      summary.skippedNoGain++;
      if (existsSync(outPath)) {
        try {
          unlinkSync(outPath);
        } catch {
          /* ignore */
        }
      }
      continue;
    }

    const tmpPath = `${outPath}.tmp-${process.pid}`;
    writeFileSync(tmpPath, compressed);
    renameSync(tmpPath, outPath);

    summary.compressedCount++;
    summary.rawBytes += raw.length;
    summary.brotliBytes += compressed.length;
    summary.files.push(`${name}.br`);
  }

  if (!quiet) {
    const kb = (n) => (n / 1024).toFixed(1);
    const pct =
      summary.rawBytes > 0
        ? (((summary.rawBytes - summary.brotliBytes) / summary.rawBytes) * 100).toFixed(1)
        : '0.0';
    console.log(
      `[brotli] compressed=${summary.compressedCount} skippedSmall=${summary.skippedSmall} ` +
        `skippedNoGain=${summary.skippedNoGain} | ${kb(summary.rawBytes)}KiB -> ${kb(summary.brotliBytes)}KiB (-${pct}%)`
    );
  }

  return summary;
}

if (DIRECT) {
  if (process.env.VITE_NATIVE === '1') {
    console.log('[brotli] native bundle (VITE_NATIVE=1): skipping HTTP .br sidecars');
    process.exit(0);
  }
  const targetDist = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.resolve(ROOT, process.env.CA_DIST || 'dist');
  precompressDistBrotli(targetDist);
}
