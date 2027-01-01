/**
 * omahaMathCore component (lane PLAYBOOK, lead session 01TLQer8, Nov 19 2026): BOARD TEXTURE.
 *
 * The core's fold cells (responseTo) are keyed street / line / size band / players but not by the board, and
 * responders fold more on some boards than others at the same size.
 *
 * PEOPLE CELLS (PLO lead-26 worker sweepH, 2026-12-25): the `tex` section of peopleTables.v1.json holds people's fold
 * share to a wager by game|street|texture|players and the texture-free base cell (`all`). The pooled table this module read before
 * (playbookTexture.v2-pooled.json: every responder in one cell, both games together) is no longer loaded. The texture cell is
 * shrunk to its base, (k + M x base) / (n + M), M = 20, and applied to the core's own fold probability as a RATIO:
 *   p' = p x shrunk(texture) / base
 *
 * Pure, never throws: no game, no measured cell or bad input returns p unchanged with the reason.
 */
import { peopleCell } from './OmahaMathCoreTables.js';

export const PLAYBOOK_TEXTURE_VERSION = 'playbook-texture-v3-people';
export const PLAYBOOK_TEXTURE_SHRINK_M = 20;

export type TextureClass =
  | 'paired_flush3'
  | 'paired_twotone'
  | 'paired_rainbow'
  | 'unpaired_flush3'
  | 'unpaired_twotone'
  | 'unpaired_rainbow';

/** Texture of a board of integer cards (card = rank * 4 + suit). */
export function boardTexture(board: readonly number[]): TextureClass | null {
  if (board.length < 3 || board.length > 5) return null;
  const ranks = new Set<number>();
  const suits = [0, 0, 0, 0];
  for (const c of board) {
    if (!Number.isInteger(c) || c < 0 || c > 51) return null;
    ranks.add(c >> 2);
    suits[c & 3]++;
  }
  const paired = ranks.size < board.length;
  const m = Math.max(...suits);
  const s = m >= 3 ? 'flush3' : m === 2 ? 'twotone' : 'rainbow';
  return `${paired ? 'paired' : 'unpaired'}_${s}` as TextureClass;
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Texture-adjusted fold probability facing a postflop wager (people's cells; every responder, no label). */
export function textureFold(k: {
  game?: 'plo4' | 'plo5';
  street: 'flop' | 'turn' | 'river';
  board: readonly number[];
  band: 'small' | 'half' | 'twothirds' | 'pot' | 'allin';
  players: 'hu' | 'mw';
  p: number;
}): { p: number; source: string } {
  const p = clamp01(k.p);
  try {
    const tex = boardTexture(k.board);
    if (!tex) return { p, source: 'texture: bad board, unchanged' };
    if (p <= 0 || p >= 1) return { p, source: 'texture: fold 0 or 1, unchanged' };
    if (!k.game) return { p, source: 'texture: no game, unchanged' };
    const baseKey = `${k.game}|${k.street}|all|${k.players}`;
    const base = peopleCell('tex', [baseKey])?.cell;
    const bf = base?.fold ?? 0;
    if (!base || !(bf > 0) || !(bf < 1))
      return { p, source: `texture: no measured people base cell ${baseKey}, unchanged` };
    const key = `${k.game}|${k.street}|${tex}|${k.players}`;
    const c = peopleCell('tex', [key])?.cell;
    if (!c) return { p, source: `texture: no measured people cell ${key}, unchanged` };
    const M = PLAYBOOK_TEXTURE_SHRINK_M;
    const shrunk = ((c.fold ?? 0) * c.n + M * bf) / (c.n + M);
    const out = clamp01((p * shrunk) / bf);
    return {
      p: out,
      source: `texture ${tex}: fold ${r3(p)} x ${r3(shrunk)}/${r3(bf)} = ${r3(out)} [people ${key} n=${c.n} shrunk to ${baseKey} n=${base.n}; ${PLAYBOOK_TEXTURE_VERSION}]`,
    };
  } catch (e) {
    return { p, source: `texture error (${(e as Error).message}): unchanged` };
  }
}
