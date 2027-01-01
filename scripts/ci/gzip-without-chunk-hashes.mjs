import { gzipSync } from 'node:zlib';

/**
 * The gzip size of a built chunk, counted without the content hashes in the
 * names of the chunks it imports.
 *
 * A chunk names its imports as `vendor-react-DXUgpGHC-v6.js`. Those eight
 * characters are different whenever ANY imported chunk changes, and gzip packs
 * one set of random characters a few bytes better than another. So the same
 * page measured 2.97 to 3.00 KB from one build to the next, and on 2026-12-26 a
 * pull request that touched no Stats file was refused at a 3 KB limit (#14618).
 * A size budget judges the code somebody wrote, not the names of other files.
 */
const CHUNK_HASH = /-[A-Za-z0-9_-]{8}(-v\d+\.(?:js|css))/g;

export const withoutChunkHashes = (source) => source.replace(CHUNK_HASH, '-xxxxxxxx$1');

export const gzipBytesWithoutChunkHashes = (source) =>
  gzipSync(Buffer.from(withoutChunkHashes(source), 'utf8'), { level: 9 }).length;
