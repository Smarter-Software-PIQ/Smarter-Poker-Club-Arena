/**
 * Law: board texture moves the measured fold share of a responder (lane PLAYBOOK). Constructed boards.
 */
import { describe, expect, it } from 'vitest';
import { parseCardString } from './OmahaMathCoreEval.js';
import { OMAHA_MATH_CORE_TABLES, peopleCell } from './OmahaMathCoreTables.js';
import { boardTexture, textureFold } from './OmahaMathCorePlaybookTexture.js';

describe('omahaMathCore PLAYBOOK board texture', () => {
  it('the texture cells are measured people cells of public actions', () => {
    expect(OMAHA_MATH_CORE_TABLES.map((t) => t.provenance)).toContain('public_actions');
    expect(peopleCell('tex', ['plo4|flop|all|hu'])?.cell.people).toBeGreaterThanOrEqual(8);
  });

  it('classifies boards', () => {
    expect(boardTexture(parseCardString('Ks9s5s'))).toBe('unpaired_flush3');
    expect(boardTexture(parseCardString('KsKd5h'))).toBe('paired_rainbow');
    expect(boardTexture(parseCardString('Ks9d5h'))).toBe('unpaired_rainbow');
    expect(boardTexture(parseCardString('Ks9s5h2d'))).toBe('unpaired_twotone');
    expect(boardTexture([])).toBeNull();
  });

  it("a paired flop raises people's fold share against a heads-up bet; an unpaired two-tone flop lowers it; no game or no cell changes nothing", () => {
    const base = {
      game: 'plo4' as const,
      street: 'flop' as const,
      band: 'small' as const,
      players: 'hu' as const,
      p: 0.2,
    };
    const paired = textureFold({ ...base, board: parseCardString('KsKd5h') });
    const wet = textureFold({ ...base, board: parseCardString('Ks9s5h') });
    expect(paired.p).toBeGreaterThan(0.2);
    expect(wet.p).toBeLessThan(0.2);
    expect(paired.source).toContain('texture paired_rainbow');
    expect(paired.source).toContain('people plo4|flop|paired_rainbow|hu');
    // PLO5 has no measured people cell (one person gave most of its rows): the fold share is left as it is
    expect(textureFold({ ...base, game: 'plo5', board: parseCardString('KsKd5h') }).p).toBe(0.2);
    expect(textureFold({ ...base, game: undefined, board: parseCardString('KsKd5h') }).p).toBe(0.2);
  });

  it("the adjustment is a ratio on the core's own fold probability", () => {
    const k = {
      game: 'plo4' as const,
      street: 'flop' as const,
      band: 'small' as const,
      players: 'hu' as const,
      board: parseCardString('KsKd5h'),
    };
    const a = textureFold({ ...k, p: 0.1 });
    const b = textureFold({ ...k, p: 0.3 });
    expect(b.p / a.p).toBeCloseTo(3, 6);
  });

  it('bad input or a missing cell leaves the fold share unchanged, never throws', () => {
    const k = {
      street: 'flop' as const,
      band: 'small' as const,
      players: 'hu' as const,
    };
    expect(textureFold({ ...k, board: [], p: 0.4 }).p).toBe(0.4);
    expect(textureFold({ ...k, board: parseCardString('Ks9d5h'), p: 0 }).p).toBe(0);
    expect(textureFold({ ...k, board: parseCardString('Ks9d5h'), p: Number.NaN }).p).toBe(0);
    expect(
      textureFold({
        ...k,
        street: 'river',
        band: 'allin',
        players: 'mw',
        board: parseCardString('Ks9d5h2c3d'),
        p: 0.5,
      }).p
    ).toBeGreaterThanOrEqual(0);
  });
});
