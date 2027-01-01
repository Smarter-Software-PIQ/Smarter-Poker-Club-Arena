/**
 * LAW: a new Horse decision path reads an opponent through the shared read, and a new hand floor on a read has a
 * recorded reason (shared memory swarm, worker shm-verify, 2026-12-27).
 *
 * Why: on Dec 27, 12:30 AM to 4:00 PM Central, a Horse held 0 hands of a player the platform held 20+ hands of at
 * 55.0% of 81,819 first decisions and the platform's record at none. The platform's record reached a decision only
 * where one option carried it; every other read was written straight on the Horse's own short memory (369 calls in
 * 30 files), beside 128 hand floors in 53 files (a 15-hand gate in a heads-up match that lasts 18 hands). Nothing
 * stopped the next read from being written the same way
 * (docs/horse-root-causes.d/nothing-measured-what-a-horse-knew-at-its-first-decision.md).
 *
 * The inputs come from the real producer: scripts/ci/opponent-read-inventory.mjs scans the source tree itself; the
 * inventory docs/horse-opponent-read-inventory.json records what existed on Dec 27. Pinned:
 *   A  the tree holds no HorseMind method the inventory has not classified, no file with more direct opponent reads
 *      than recorded, and no file with more hand floors than recorded; every recorded entry carries a reason;
 *   B  the scanner sees a new read, a new floor and a new method in a copy of the real source (it fails on the
 *      code this law exists to stop);
 *   C  the shared read exists where the message sends the author.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
// a plain .mjs script with no type declarations: loaded through a path the type checker does not follow
const SCANNER: string = '../scripts/ci/opponent-read-inventory.mjs';

describe('a new opponent read goes through the shared read', () => {
  it('A: the tree has nothing the inventory does not record', async () => {
    const m = await import(SCANNER);
    const inventory = JSON.parse(readFileSync(join(ROOT, m.INVENTORY_PATH), 'utf8'));
    const found = m.scan(ROOT, inventory.readMethods);
    expect(found.methods.length).toBeGreaterThan(100);
    expect(Object.keys(found.reads).length).toBeGreaterThan(5);
    expect(m.compare(found, inventory)).toEqual([]);
  });

  it('B: a new direct read, a new floor and a new method are each refused', async () => {
    const m = await import(SCANNER);
    const inventory = JSON.parse(readFileSync(join(ROOT, m.INVENTORY_PATH), 'utf8'));
    const tmp = mkdtempSync(join(tmpdir(), 'opponent-read-law-'));
    try {
      const mind = join(tmp, m.HORSE_MIND_PATH);
      mkdirSync(dirname(mind), { recursive: true });
      cpSync(join(ROOT, m.HORSE_MIND_PATH), mind);
      const rule = join(tmp, 'server/src/engine/HorseNewRule.ts');
      writeFileSync(
        rule,
        "import { HorseMind } from './HorseMind';\nexport const f = (id: string) => {\n  const s = HorseMind.getStats(id);\n  return s.hands >= 15 ? HorseMind.riverFoldRate(id) : 0;\n};\n"
      );
      const withRule = m.compare(m.scan(tmp, inventory.readMethods), inventory);
      expect(
        withRule.some((p: string) =>
          p.includes('HorseNewRule.ts: 2 direct HorseMind opponent reads, 0 recorded')
        )
      ).toBe(true);
      expect(
        withRule.some((p: string) => p.includes('HorseNewRule.ts: 1 hand-count floors, 0 recorded'))
      ).toBe(true);

      rmSync(rule);
      writeFileSync(
        mind,
        readFileSync(mind, 'utf8').replace(
          'export class HorseMind {',
          'export class HorseMind {\n  static jamRateOf(id: string): number {\n    return id.length;\n  }'
        )
      );
      const withMethod = m.compare(m.scan(tmp, inventory.readMethods), inventory);
      expect(withMethod.some((p: string) => p.startsWith('HorseMind.jamRateOf is new'))).toBe(true);

      // an entry without a reason is refused too
      const bare = { ...inventory, reads: { ...inventory.reads } };
      const first = Object.keys(inventory.reads)[0];
      bare.reads[first] = { count: inventory.reads[first].count, reason: '' };
      mkdirSync(dirname(join(tmp, first)), { recursive: true });
      cpSync(join(ROOT, first), join(tmp, first));
      expect(
        m
          .compare(m.scan(tmp, inventory.readMethods), bare)
          .some((p: string) => p.includes('has no reason'))
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('C: the shared read the message names exists', () => {
    const p = join(ROOT, 'server/src/engine/opponentKnowledge/decisionOpponentKnowledge.ts');
    expect(existsSync(p)).toBe(true);
    expect(readFileSync(p, 'utf8')).toContain('export function decisionOpponentKnowledge(');
  });
});
