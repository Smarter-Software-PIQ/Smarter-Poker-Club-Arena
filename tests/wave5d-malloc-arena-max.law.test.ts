/**
 * LAW: Wave 5D glibc MALLOC_ARENA_MAX=4 Cap & Immutable OCI Image Allowlist.
 *
 * Caps glibc per-thread malloc arenas at 4 inside server/Dockerfile so the
 * multi-threaded Node.js + worker_threads + SQLite engine stops retaining
 * multi-GB fragmented native RSS across 40+ arenas, and keeps both OCI image
 * verifiers (engine-image-archive.py and read-scoped-operator-image.py) in
 * lockstep with that exact environment variable name.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('Wave 5D MALLOC_ARENA_MAX=4 native RSS cap', () => {
  it('pins ENV MALLOC_ARENA_MAX=4 in server/Dockerfile and registers it in both OCI image ENV_NAMES allowlists', () => {
    expect(read('server/Dockerfile')).toContain('ENV MALLOC_ARENA_MAX=4');
    expect(read('server/scripts/engine-image-archive.py')).toContain("'MALLOC_ARENA_MAX'");
    expect(read('scripts/ci/read-scoped-operator-image.py')).toContain("'MALLOC_ARENA_MAX'");
  });
});
