import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  gzipBytesWithoutChunkHashes,
  withoutChunkHashes,
} from '../../scripts/ci/gzip-without-chunk-hashes.mjs';

const hash = () => randomBytes(6).toString('base64url');
const page = (body = '') =>
  ['vendor-react', 'supabase', 'StatsCharts', 'useClub', 'format', 'icons']
    .map((name, i) => `import{a as v${i}}from"./${name}-${hash()}-v6.js";`)
    .join('') + `const x="Total-Winnings-v6";${body}export{x};`;

describe('a page size limit judges the page, not the names of other files', () => {
  it('gives one size to one page, whatever its imports are hashed to', () => {
    const sizes = new Set(Array.from({ length: 200 }, () => gzipBytesWithoutChunkHashes(page())));
    expect(sizes.size).toBe(1);
  });

  it('still counts code that somebody adds', () => {
    const added = Array.from({ length: 40 }, (_, i) => `function f${i}(){return ${i * 7919}}`);
    expect(gzipBytesWithoutChunkHashes(page(added.join('')))).toBeGreaterThan(
      gzipBytesWithoutChunkHashes(page()) + 100
    );
  });

  it('changes chunk names only, never ordinary text', () => {
    expect(withoutChunkHashes('"./a-b-DXUgpGHC-v6.js"')).toBe('"./a-b-xxxxxxxx-v6.js"');
    expect(withoutChunkHashes('const x="Total-Winnings-v6";')).toBe('const x="Total-Winnings-v6";');
  });

  it('is what the Stats limits are measured with', () => {
    const check = readFileSync(
      join(__dirname, '../../scripts/ci/check-stats-performance-budgets.mjs'),
      'utf8'
    );
    expect(check).toContain('gzipBytesWithoutChunkHashes(');
    expect(check).not.toContain('gzipSync(');
  });
});
