import { createClient } from '@supabase/supabase-js';
import { expect, type APIRequestContext } from '@playwright/test';
import {
  type CatalogueReader,
  type CatalogueTable,
  type FixtureFormat,
  readFixtureCatalogue,
} from './productionFixture';

/**
 * dealingTables.ts - the live tables a scoped layout proof may open: listed in
 * the catalogue AND dealing according to the engine, fullest first. One read,
 * shared by the desktop and the phone proof, which run in the same job.
 */
export const CLUB_ID = process.env.E2E_CLUB_ID || 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
export const UNION_ID = process.env.E2E_UNION_ID || 'fade0000-0000-0000-0000-000000000001';
const ENGINE_HEALTH_URL = process.env.ENGINE_HEALTH_URL || 'https://engine.smarter.poker/health';
const MAX_GAMEPLAY_SILENCE_MS = 45_000;
export const FORMATS: readonly FixtureFormat[] = ['cash', 'mtt', 'spin', 'sng'];

export interface Dealing {
  id: string;
  format: FixtureFormat;
  capacity: number;
  seated: number;
}

interface Selection {
  catalogue: CatalogueTable[] | null;
  error: string | null;
  dealing: Set<string>;
  byCapacity: Map<number, Dealing[]>;
}

/** Engine-reported dealing tables among the candidates (never the fleet verdict). */
export async function engineDealing(request: APIRequestContext, ids: readonly string[]) {
  const dealing = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += 32) {
    const batch = ids.slice(offset, offset + 32);
    const url = new URL(ENGINE_HEALTH_URL);
    url.searchParams.set('cb', String(Date.now()));
    url.searchParams.set('liveness_table_ids', batch.join(','));
    const response = await request.get(url.toString(), {
      timeout: 15_000,
      headers: { 'cache-control': 'no-store' },
    });
    expect(response.status(), 'the public engine health endpoint did not answer 200').toBe(200);
    const health = (await response.json()) as {
      tableLiveness?: {
        tableId: string;
        paused: boolean;
        seated: number;
        dealable: number;
        handCount: number;
        msSinceProgress: number;
      }[];
    };
    for (const table of health.tableLiveness ?? [])
      if (
        batch.includes(table.tableId) &&
        !table.paused &&
        table.seated >= 2 &&
        table.dealable >= 2 &&
        table.handCount >= 1 &&
        table.msSinceProgress <= MAX_GAMEPLAY_SILENCE_MS
      )
        dealing.add(table.tableId);
  }
  return dealing;
}

let selection: Promise<Selection> | null = null;

/** One read of the catalogue for every format, then the engine for those tables. */
export function selectDealingTables(request: APIRequestContext): Promise<Selection> {
  selection ??= (async () => {
    const url = process.env.SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
    const db = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    }) as unknown as CatalogueReader;
    const catalogue: CatalogueTable[] = [];
    for (const format of FORMATS) {
      const read = await readFixtureCatalogue(db, {
        format,
        minSeated: 2,
        clubIds: [CLUB_ID, UNION_ID],
      });
      if (!read.catalogue)
        return { catalogue: null, error: read.error, dealing: new Set(), byCapacity: new Map() };
      catalogue.push(...read.catalogue);
    }
    const candidates = catalogue.filter(
      (row) => (row.seated ?? 0) >= 2 && row.capacity !== null && row.format !== null
    );
    const dealing = candidates.length
      ? await engineDealing(
          request,
          candidates.map((row) => row.id)
        )
      : new Set<string>();
    const byCapacity = new Map<number, Dealing[]>();
    for (const row of candidates) {
      if (!dealing.has(row.id)) continue;
      const list = byCapacity.get(row.capacity!) ?? [];
      list.push({ id: row.id, format: row.format!, capacity: row.capacity!, seated: row.seated! });
      byCapacity.set(row.capacity!, list);
    }
    // The fullest table first: more chairs painted means more is measured.
    for (const list of byCapacity.values()) list.sort((a, b) => b.seated - a.seated);
    return { catalogue, error: null, dealing, byCapacity };
  })();
  return selection;
}
