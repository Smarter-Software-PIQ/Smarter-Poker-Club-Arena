import { describe, expect, it } from 'vitest';
import {
  BOARD_TEXTURE_BUCKETS,
  REGIME_SHIFT_DEFAULT_BASE_CAP,
  REGIME_SHIFT_DEFAULT_MIN_CAP,
  STACK_DEPTH_BUCKETS,
  boardTextureBucketOf,
  regimeShiftDivergenceZ,
  regimeShiftDriftCap,
  stackDepthBucketOf,
  type PublicBoardCard,
} from './HorseOpponentRegimeShift.js';

describe('HorseOpponentRegimeShift laws', () => {
  describe('regimeShiftDriftCap: bounds, continuity, monotonicity, noise protection, and fast adaptation', () => {
    it('stays strictly within [minCap, baseCap] across extreme and degenerate inputs', () => {
      const cases = [
        { recentHits: 0, recentOpps: 0, lifetimeRate: 0.2, lifetimeOpps: 100 },
        { recentHits: 10, recentOpps: 10, lifetimeRate: 0.2, lifetimeOpps: 0 },
        { recentHits: 0, recentOpps: 100, lifetimeRate: 1.0, lifetimeOpps: 1000 },
        { recentHits: 100, recentOpps: 100, lifetimeRate: 0.0, lifetimeOpps: 1000 },
        { recentHits: -5, recentOpps: 10, lifetimeRate: 0.5, lifetimeOpps: 50 },
        { recentHits: 50, recentOpps: 10, lifetimeRate: 0.5, lifetimeOpps: 50 },
        { recentHits: Number.NaN, recentOpps: 10, lifetimeRate: 0.2, lifetimeOpps: 100 },
        { recentHits: 5, recentOpps: 10, lifetimeRate: Number.NaN, lifetimeOpps: 100 },
      ];

      for (const input of cases) {
        const cap = regimeShiftDriftCap(input);
        expect(Number.isFinite(cap)).toBe(true);
        expect(cap).toBeGreaterThanOrEqual(REGIME_SHIFT_DEFAULT_MIN_CAP);
        expect(cap).toBeLessThanOrEqual(REGIME_SHIFT_DEFAULT_BASE_CAP);
      }

      // Custom bounds
      const custom = regimeShiftDriftCap({
        recentHits: 20,
        recentOpps: 20,
        lifetimeRate: 0.05,
        lifetimeOpps: 500,
        baseCap: 40,
        minCap: 6,
      });
      expect(custom).toBeGreaterThanOrEqual(6);
      expect(custom).toBeLessThanOrEqual(40);
      expect(custom).toBeLessThan(8);
    });

    it('returns exact baseCap when recent rate matches lifetime rate or sample is empty', () => {
      expect(
        regimeShiftDriftCap({
          recentHits: 0,
          recentOpps: 0,
          lifetimeRate: 0.12,
          lifetimeOpps: 200,
        })
      ).toBe(32);

      expect(
        regimeShiftDriftCap({
          recentHits: 3,
          recentOpps: 25,
          lifetimeRate: 0.12,
          lifetimeOpps: 200,
        })
      ).toBe(32);

      expect(
        regimeShiftDivergenceZ({
          recentHits: 3,
          recentOpps: 25,
          lifetimeRate: 0.12,
          lifetimeOpps: 200,
        })
      ).toBe(0);
    });

    it('is continuous with no cliff jumps across small perturbations in recentHits and recentOpps', () => {
      const lifetimeRate = 0.12;
      const lifetimeOpps = 200;
      const recentOpps = 14;
      const step = 0.05;
      let prev = regimeShiftDriftCap({
        recentHits: 0,
        recentOpps,
        lifetimeRate,
        lifetimeOpps,
      });

      for (let h = step; h <= recentOpps; h += step) {
        const curr = regimeShiftDriftCap({
          recentHits: h,
          recentOpps,
          lifetimeRate,
          lifetimeOpps,
        });
        expect(Math.abs(curr - prev)).toBeLessThan(0.35);
        prev = curr;
      }
    });

    it('is monotonically non-increasing as divergence increases in either direction (tilt up or tighten down)', () => {
      // Tilting upward from 15% lifetime
      let prevUp = regimeShiftDriftCap({
        recentHits: 3,
        recentOpps: 20,
        lifetimeRate: 0.15,
        lifetimeOpps: 200,
      });
      for (let hits = 4; hits <= 20; hits++) {
        const curr = regimeShiftDriftCap({
          recentHits: hits,
          recentOpps: 20,
          lifetimeRate: 0.15,
          lifetimeOpps: 200,
        });
        expect(curr).toBeLessThanOrEqual(prevUp + 1e-12);
        prevUp = curr;
      }

      // Tightening downward from 70% lifetime
      let prevDown = regimeShiftDriftCap({
        recentHits: 14,
        recentOpps: 20,
        lifetimeRate: 0.7,
        lifetimeOpps: 200,
      });
      for (let hits = 13; hits >= 0; hits--) {
        const curr = regimeShiftDriftCap({
          recentHits: hits,
          recentOpps: 20,
          lifetimeRate: 0.7,
          lifetimeOpps: 200,
        });
        expect(curr).toBeLessThanOrEqual(prevDown + 1e-12);
        prevDown = curr;
      }
    });

    it('is monotonically non-increasing as recent sample size or lifetime precision grows at fixed divergent rate', () => {
      // Growing recent sample at 75% vs 12% lifetime
      let prevByRecent = REGIME_SHIFT_DEFAULT_BASE_CAP;
      for (let n = 1; n <= 24; n++) {
        const curr = regimeShiftDriftCap({
          recentHits: 0.75 * n,
          recentOpps: n,
          lifetimeRate: 0.12,
          lifetimeOpps: 200,
        });
        expect(curr).toBeLessThanOrEqual(prevByRecent + 1e-12);
        prevByRecent = curr;
      }

      // Growing lifetime precision at fixed recent divergence
      let prevByLife = REGIME_SHIFT_DEFAULT_BASE_CAP;
      for (const nLife of [2, 5, 10, 25, 50, 100, 300, 1000]) {
        const curr = regimeShiftDriftCap({
          recentHits: 8,
          recentOpps: 12,
          lifetimeRate: 0.15,
          lifetimeOpps: nLife,
        });
        expect(curr).toBeLessThanOrEqual(prevByLife + 1e-12);
        prevByLife = curr;
      }
    });

    it('protects tight regulars from 2-hand variance (near-zero shift on small/noisy samples)', () => {
      // Tight 12% reg opens 2 of 2 hands: should stay rock-steady near baseCap (32)
      const twoHandNoise = regimeShiftDriftCap({
        recentHits: 2,
        recentOpps: 2,
        lifetimeRate: 0.12,
        lifetimeOpps: 200,
      });
      expect(twoHandNoise).toBeGreaterThan(30.5);

      // 25% reg opens 2 of 2 hands: practically zero shift
      const regTwoHandNoise = regimeShiftDriftCap({
        recentHits: 2,
        recentOpps: 2,
        lifetimeRate: 0.25,
        lifetimeOpps: 200,
      });
      expect(regTwoHandNoise).toBeGreaterThan(31.2);

      // Normal session noise (3 of 14 vs 12% lifetime)
      const normalVariance = regimeShiftDriftCap({
        recentHits: 3,
        recentOpps: 14,
        lifetimeRate: 0.12,
        lifetimeOpps: 200,
      });
      expect(normalVariance).toBeGreaterThan(31.5);
    });

    it('adapts fast on genuine gear-shifts (tilting regular and tightening maniac)', () => {
      // Tight 12% lifetime player shoving 10 of 14 recent hands drops drift cap smoothly toward 8
      const tiltingReg14 = regimeShiftDriftCap({
        recentHits: 10,
        recentOpps: 14,
        lifetimeRate: 0.12,
        lifetimeOpps: 200,
      });
      expect(tiltingReg14).toBeLessThan(10);
      expect(tiltingReg14).toBeGreaterThanOrEqual(8);

      // Within 7 hands (6 of 7 raises by a 12% regular), drift cap already drops below half of baseCap
      const tiltingReg7 = regimeShiftDriftCap({
        recentHits: 6,
        recentOpps: 7,
        lifetimeRate: 0.12,
        lifetimeOpps: 200,
      });
      expect(tiltingReg7).toBeLessThan(16);

      // 70% maniac tightening to 1 of 10 hands drops drift cap below half of baseCap
      const tighteningManiac = regimeShiftDriftCap({
        recentHits: 1,
        recentOpps: 10,
        lifetimeRate: 0.7,
        lifetimeOpps: 200,
      });
      expect(tighteningManiac).toBeLessThan(16);
      expect(tighteningManiac).toBeGreaterThanOrEqual(8);
    });

    it('is 100% deterministic across repeated calls', () => {
      const input = {
        recentHits: 10,
        recentOpps: 14,
        lifetimeRate: 0.12,
        lifetimeOpps: 200,
      };
      const first = regimeShiftDriftCap(input);
      for (let i = 0; i < 50; i++) {
        expect(regimeShiftDriftCap(input)).toBe(first);
      }
    });
  });

  describe('boardTextureBucketOf: deterministic public board classifier', () => {
    it('classifies all 4 board texture buckets accurately and respects precedence', () => {
      // Paired (takes precedence over monotone and connected)
      expect(boardTextureBucketOf(['Ks', 'Kd', '7c'])).toBe('paired');
      expect(boardTextureBucketOf(['Ah', 'Ad', 'Ac'])).toBe('paired');
      expect(boardTextureBucketOf(['9h', '9d', '8h', '7h'])).toBe('paired');

      // Monotone (unpaired, >= 3 same suit; takes precedence over connected)
      expect(boardTextureBucketOf(['Ah', '8h', '3h'])).toBe('monotone');
      expect(boardTextureBucketOf(['9s', '8s', '7s'])).toBe('monotone');
      expect(boardTextureBucketOf(['Kc', '7c', '2d', '4c'])).toBe('monotone');

      // Connected (unpaired, non-monotone, >= 3 distinct ranks in a 5-rank window)
      expect(boardTextureBucketOf(['9s', '8d', '7c'])).toBe('connected');
      expect(boardTextureBucketOf(['Js', '9d', '7c'])).toBe('connected');
      expect(boardTextureBucketOf(['As', '4d', '2c'])).toBe('connected'); // wheel Ace-low
      expect(boardTextureBucketOf(['Ks', 'Qd', 'Tc'])).toBe('connected');
      expect(boardTextureBucketOf(['As', '8d', '6c', '5h'])).toBe('connected');

      // Dry (unpaired, non-monotone, disconnected)
      expect(boardTextureBucketOf(['As', '8d', '3c'])).toBe('dry');
      expect(boardTextureBucketOf(['Ks', '7d', '2c'])).toBe('dry');
      expect(boardTextureBucketOf(['Qs', '6d', '2c', 'Jh'])).toBe('dry');
      expect(boardTextureBucketOf([])).toBe('dry');
      expect(boardTextureBucketOf(['As', 'Kd'])).toBe('dry');
    });

    it('supports both engine Card objects and compact string notations, and is order-invariant', () => {
      const objBoard: PublicBoardCard[] = [
        { rank: '9', suit: 'spades' },
        { rank: '8', suit: 'diamonds' },
        { rank: '7', suit: 'clubs' },
      ];
      expect(boardTextureBucketOf(objBoard)).toBe('connected');
      expect(boardTextureBucketOf([...objBoard].reverse())).toBe('connected');
      expect(boardTextureBucketOf(['10s', '8d', '6c'])).toBe('connected');
      expect(
        boardTextureBucketOf([
          { rank: 'A', suit: 'hearts' },
          { rank: '8', suit: 'hearts' },
          { rank: '3', suit: 'hearts' },
        ])
      ).toBe('monotone');

      // Every declared bucket is reachable
      const seen = new Set([
        boardTextureBucketOf(['Ks', 'Kd', '2c']),
        boardTextureBucketOf(['Ah', '7h', '2h']),
        boardTextureBucketOf(['Ts', '9d', '7c']),
        boardTextureBucketOf(['As', '8d', '2c']),
      ]);
      for (const bucket of BOARD_TEXTURE_BUCKETS) {
        expect(seen.has(bucket)).toBe(true);
      }
    });
  });

  describe('stackDepthBucketOf: deterministic effective stack depth classifier', () => {
    it('covers all 4 stack depth buckets and exact boundaries', () => {
      expect(stackDepthBucketOf(0)).toBe('le20');
      expect(stackDepthBucketOf(12.5)).toBe('le20');
      expect(stackDepthBucketOf(20)).toBe('le20');

      expect(stackDepthBucketOf(20.01)).toBe('d20_50');
      expect(stackDepthBucketOf(35)).toBe('d20_50');
      expect(stackDepthBucketOf(50)).toBe('d20_50');

      expect(stackDepthBucketOf(50.01)).toBe('d50_100');
      expect(stackDepthBucketOf(75)).toBe('d50_100');
      expect(stackDepthBucketOf(100)).toBe('d50_100');

      expect(stackDepthBucketOf(100.01)).toBe('gt100');
      expect(stackDepthBucketOf(250)).toBe('gt100');
      expect(stackDepthBucketOf(Number.POSITIVE_INFINITY)).toBe('gt100');

      const seen = new Set([
        stackDepthBucketOf(15),
        stackDepthBucketOf(35),
        stackDepthBucketOf(75),
        stackDepthBucketOf(150),
      ]);
      for (const bucket of STACK_DEPTH_BUCKETS) {
        expect(seen.has(bucket)).toBe(true);
      }
    });
  });
});
