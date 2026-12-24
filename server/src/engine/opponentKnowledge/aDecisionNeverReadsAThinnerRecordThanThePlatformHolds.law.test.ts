/**
 * LAW: a decision never reads a thinner record than the platform holds, where the shared opponent read exists for it.
 *
 * Owner order 2026-12-22: Horses "NEED TO SELF ADJUST TO REAL TIME PLAY, THEY HAVE INFO TO ALL THE REAL TIME DATA AND
 * PREVIOUS DATA". Three parts:
 *  A. the read itself: it uses the widest tier it was handed up to the declared strengths (a player drifts, so an old
 *     record is never worth more than its strength), equals the population with no evidence, moves toward each tier by n / (n + strength), has no step,
 *     and takes the Horse's own view only where that view holds more than the platform tier;
 *  B. the read has no identity input and no clock, random draw or write;
 *  C. a consumer declared in consumers.d reads its statistics through decisionOpponentKnowledge and never through a
 *     thin HorseMind accessor of the same statistic kind.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OPPONENT_KNOWLEDGE_STATS,
  OPPONENT_KNOWLEDGE_THIN_ACCESSORS,
  opponentKnowledge,
  opponentKnowledgeKind,
} from './OpponentKnowledge.js';
import { OPPONENT_KNOWLEDGE_PROFILE_KEYS } from './decisionOpponentKnowledge.js';

const HERE = __dirname;
const REPO = resolve(HERE, '..', '..', '..', '..');
const STATS = Object.values(OPPONENT_KNOWLEDGE_STATS);

/** The violations of one consumer declaration (pure, so the law can prove it fails on a bad consumer). */
export function consumerViolations(
  decl: { option?: unknown; stats?: unknown; files?: unknown },
  readSource: (file: string) => string | null
): string[] {
  const out: string[] = [];
  const stats = Array.isArray(decl.stats) ? (decl.stats as unknown[]) : [];
  const files = Array.isArray(decl.files) ? (decl.files as unknown[]) : [];
  if (typeof decl.option !== 'string' || !/^[a-z][A-Za-z0-9]{2,63}$/.test(decl.option))
    out.push('option name');
  if (stats.length === 0) out.push('no statistic declared');
  if (files.length === 0) out.push('no file declared');
  const kinds = new Set<string>();
  for (const s of stats) {
    const kind = typeof s === 'string' ? opponentKnowledgeKind(s) : null;
    if (!kind) out.push(`undeclared statistic ${String(s)}`);
    else kinds.add(kind);
  }
  for (const f of files) {
    const src = typeof f === 'string' ? readSource(f) : null;
    if (src === null) {
      out.push(`missing file ${String(f)}`);
      continue;
    }
    if (!/\bdecisionOpponentKnowledge\b/.test(src))
      out.push(`${String(f)} does not call the shared read`);
    for (const kind of kinds)
      for (const accessor of OPPONENT_KNOWLEDGE_THIN_ACCESSORS[kind])
        if (new RegExp(`HorseMind\\s*\\.\\s*${accessor}\\s*\\(`).test(src))
          out.push(`${String(f)} reads ${kind} through the thin accessor HorseMind.${accessor}`);
  }
  return out;
}

describe('A: the shared read never rests on less than it was handed', () => {
  it('every declared statistic has positive strengths, a kind with thin accessors and profile keys', () => {
    expect(STATS.length).toBeGreaterThanOrEqual(18);
    for (const s of STATS) {
      expect(s.k).toBeGreaterThan(0);
      expect(s.kr).toBeGreaterThan(0);
      expect(s.k2).toBeGreaterThan(0);
      const kind = opponentKnowledgeKind(s.id);
      expect(kind, s.id).not.toBeNull();
      expect(OPPONENT_KNOWLEDGE_PROFILE_KEYS[kind as string]?.length ?? 0, s.id).toBeGreaterThan(0);
    }
  });

  it('no evidence is the population; an undeclared statistic or a bad prior answers null', () => {
    for (const s of STATS) {
      const r = opponentKnowledge(s.id, {}, 0.37);
      expect(r?.p).toBeCloseTo(0.37, 12);
      expect(r?.n).toBe(0);
      expect(r?.tier).toBe('prior');
      expect(opponentKnowledge(s.id, null, 0.37)?.p).toBeCloseTo(0.37, 12);
    }
    expect(opponentKnowledge('holdem.cash.nothing', {}, 0.3)).toBeNull();
    expect(opponentKnowledge('holdem.cash.vpip', {}, 1.2)).toBeNull();
    expect(opponentKnowledge('holdem.cash.vpip', {}, Number.NaN)).toBeNull();
  });

  it('the effective sample is at least the widest tier held, up to the declared strengths, and never above it', () => {
    let seed = 20261222;
    const rnd = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (const s of STATS)
      for (let i = 0; i < 400; i++) {
        const mk = (): [number, number] | undefined => {
          if (rnd() < 0.3) return undefined;
          const n = Math.floor(rnd() * rnd() * 3000);
          return [n, Math.floor(rnd() * (n + 1))];
        };
        const tiers = { now: mk(), recent: mk(), lifetime: mk(), own: mk() };
        const r = opponentKnowledge(s.id, tiers, rnd());
        expect(r).not.toBeNull();
        const life = Math.max(tiers.lifetime?.[0] ?? 0, tiers.own?.[0] ?? 0);
        const widest = Math.max(tiers.now?.[0] ?? 0, tiers.recent?.[0] ?? 0, life);
        const total = (tiers.now?.[0] ?? 0) + (tiers.recent?.[0] ?? 0) + life;
        expect(r!.n).toBeGreaterThanOrEqual(Math.min(widest, s.k2, s.kr) - 1e-9);
        expect(r!.n).toBeLessThanOrEqual(total + 1e-9);
        expect(r!.p).toBeGreaterThanOrEqual(0);
        expect(r!.p).toBeLessThanOrEqual(1);
        expect(r!.se).toBeGreaterThan(-1e-12);
      }
  });

  it('each tier moves the answer by n / (n + strength): no step at any hand count', () => {
    const s = OPPONENT_KNOWLEDGE_STATS['omaha.cash.threeBet'];
    let last = 0.1;
    for (let n = 0; n <= 400; n++) {
      const r = opponentKnowledge(s.id, { lifetime: [n, n] }, 0.1)!;
      expect(r.p).toBeCloseTo((n + s.k * 0.1) / (n + s.k), 12);
      expect(r.p - last).toBeLessThan(0.2);
      expect(r.p).toBeGreaterThanOrEqual(last - 1e-12);
      last = r.p;
    }
    // real time first: a 40-chance session at 20% against a 2,000-chance lifetime at 52% moves most of the way
    const switched = opponentKnowledge(s.id, { now: [40, 8], lifetime: [2000, 1040] }, 0.12)!;
    const w = 40 / (40 + s.k2);
    expect(switched.p).toBeCloseTo(w * 0.2 + (1 - w) * ((1040 + s.k * 0.12) / (2000 + s.k)), 9);
    expect(switched.tier).toBe('now');
    expect(switched.switching).toBe(true);
  });

  it('the own view is used only where it holds more than the platform tier', () => {
    const id = 'holdem.cash.foldToBet';
    const thinOwn = opponentKnowledge(id, { lifetime: [500, 250], own: [6, 0] }, 0.4)!;
    const noOwn = opponentKnowledge(id, { lifetime: [500, 250] }, 0.4)!;
    expect(thinOwn.p).toBe(noOwn.p);
    expect(thinOwn.tier).toBe('lifetime');
    const ownOnly = opponentKnowledge(id, { own: [60, 30] }, 0.4)!;
    expect(ownOnly.tier === 'own' || ownOnly.tier === 'prior').toBe(true);
    expect(ownOnly.held.lifetime).toBe(0);
    expect(ownOnly.held.own).toBe(60);
  });
});

describe('B: no identity, clock, random draw or write in the shared read', () => {
  it('the two source files name no player kind and no impure call', () => {
    for (const f of ['OpponentKnowledge.ts', 'decisionOpponentKnowledge.ts']) {
      const code = readFileSync(join(HERE, f), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(code, f).not.toMatch(/is_?horse|isHuman|is_?human|is_?bot|\bhuman\b|\bperson\b/i);
      expect(code, f).not.toMatch(
        /Date\.now|Math\.random|performance\.now|setTimeout|setInterval|await\b/
      );
      expect(code, f).not.toMatch(
        /\bfrom '(node:)?(fs|net|http|https|child_process|worker_threads)'/
      );
    }
  });
});

describe('C: a declared consumer never reads the thin accessor of a statistic the shared read serves', () => {
  it('the checker refuses a thin read, a missing shared read, an undeclared statistic and a missing file', () => {
    const good =
      "import { decisionOpponentKnowledge } from './x.js';\nconst r = decisionOpponentKnowledge(id, 's', o);";
    const bad = `${good}\nconst f = HorseMind.foldVsAggressionRate(id);`;
    const decl = { option: 'someOption', stats: ['holdem.cash.foldToBet'], files: ['a.ts'] };
    expect(consumerViolations(decl, () => good)).toEqual([]);
    expect(consumerViolations(decl, () => bad).join('|')).toMatch(
      /thin accessor HorseMind\.foldVsAggressionRate/
    );
    expect(consumerViolations(decl, () => 'const x = 1;').join('|')).toMatch(
      /does not call the shared read/
    );
    expect(consumerViolations(decl, () => null).join('|')).toMatch(/missing file/);
    expect(
      consumerViolations({ ...decl, stats: ['holdem.cash.nope'] }, () => good).join('|')
    ).toMatch(/undeclared statistic/);
    // another kind's accessor is not this consumer's business
    expect(
      consumerViolations(decl, () => `${good}\nconst s = HorseMind.openRecordOf(id);`)
    ).toEqual([]);
  });

  it('every file in consumers.d passes', () => {
    const dir = join(HERE, 'consumers.d');
    expect(existsSync(join(dir, 'README.md'))).toBe(true);
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
      const decl = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Record<string, unknown>;
      expect(`${String(decl.option)}.json`, name).toBe(name);
      const violations = consumerViolations(decl, (f) =>
        existsSync(join(REPO, f)) ? readFileSync(join(REPO, f), 'utf8') : null
      );
      expect(violations, name).toEqual([]);
    }
  });
});
