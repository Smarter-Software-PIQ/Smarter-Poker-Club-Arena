/**
 * LAW: A PEOPLE TABLE'S FIT AND DRIFT READ COUNT EACH PLAYER ONCE, AND REFUSE A CELL ONE PLAYER OWNS (PLO lead-24
 * worker refit24, 2026-12-21; docs/horse-root-causes.d/measured-tables-go-stale.md).
 *
 * A people table is what PEOPLE do; a cell fed by one regular's 300 spots is his record, not the population's. On
 * the reproduction of 2026-12-21, 28 of 48 cells of the live Omaha people-fold table and 20 of 22 people cells of the
 * river opening-range table had one person giving over a third of the answers (PLO5 cash is mostly one person), and
 * nothing said so: the old fits tallied spots. This law holds:
 *   A  every fit of a table of people's play declares where its per-person error comes from (a drift adapter whose
 *      answers carry the player, or a per-person recent() of its own);
 *   B  the clustered error treats a player as one unit, and a cell where one player gave over a third of the answers
 *      is ONE_PLAYER: reported, never judged DRIFTED or IN (row adapters, per-player files, observations);
 *   C  the Horses' own cells (heroCells) and pooled tables are clustered by HAND and never refused for one player.
 */
import { describe, expect, it } from 'vitest';
import {
  DRIFT_ADAPTERS,
  ONE_PLAYER_SHARE_MAX,
  clusteredCells,
  compareCells,
} from '../scripts/ops/horse-measured-table-drift-lib.mjs';
import {
  MEASURED_TABLE_FITS,
  byHand,
  byPersonFromPerPlayer,
} from '../scripts/ops/horse-measured-table-fits.mjs';
import {
  observationCollector,
  observedCells,
} from '../scripts/ops/measured-table-observations.mjs';

const fits = MEASURED_TABLE_FITS as Record<string, Record<string, any>>;

describe('a people table counts each player once', () => {
  it('A: every people fit names its per-person error', () => {
    for (const [id, f] of Object.entries(fits)) {
      expect(typeof f.unit, id).toBe('string');
      if (!String(f.unit).startsWith('person')) continue;
      const row = f.rowAdapter ? DRIFT_ADAPTERS[f.rowAdapter] : null;
      expect(Boolean(row || typeof f.recent === 'function'), `${id}: no per-person error`).toBe(
        true
      );
      if (row) expect(row.table, id).toBe(f.table);
    }
    expect(ONE_PLAYER_SHARE_MAX).toBeCloseTo(1 / 3, 9);
  });

  it('B: one player is one unit; a cell one player owns is ONE_PLAYER', () => {
    const owned = [
      ...Array.from({ length: 40 }, () => ({ cell: 'c', player: 'A', y: 1 })),
      ...Array.from({ length: 8 }, (_, i) => ({ cell: 'c', player: `p${i}`, y: 0 })),
    ];
    const c = clusteredCells(owned).c;
    expect(c.players).toBe(9);
    expect(c.dominated).toBe(true);
    expect(compareCells({ c: { value: 0.1, n: 500 } }, { c })[0].status).toBe('ONE_PLAYER');
    const spread = Array.from({ length: 12 }, (_, i) => ({
      cell: 'c',
      player: `p${i}`,
      y: i < 6 ? 1 : 0,
    }));
    expect(clusteredCells(spread).c.dominated).toBe(false);
    // the per-player file of a fit: a merged or top-heavy cell is refused
    const r = byPersonFromPerPlayer(
      { 'x#share': { value: 0.5, n: 50 } },
      { x: { n: 40, share: 0.5, bettors: 9, topWeight: 0.4, top3Weight: 0.6, merged: false } },
      ['share']
    );
    expect(r['x#share'].dominated).toBe(true);
    // observations of a people cell: the largest person's share decides
    const o = observationCollector();
    for (let i = 0; i < 20; i++) o.observe('k', 'person:A', 0.5);
    for (let i = 0; i < 9; i++) o.observe('k', `person:p${i}`, 0.01);
    expect(observedCells(o.toJSON()).k.topShare).toBeGreaterThan(ONE_PLAYER_SHARE_MAX);
  });

  it('C: Horse cells and pooled tables are clustered by hand, never refused for one player', () => {
    for (const [id, f] of Object.entries(fits))
      if (f.unit === 'hand') expect(f.recent, id).toBeTruthy();
    const h = byHand({ x: { value: 0.3, n: 200 } }).x;
    expect(h).toMatchObject({ unit: 'hand', players: 200 });
    expect(h.dominated).toBeUndefined();
  });
});
