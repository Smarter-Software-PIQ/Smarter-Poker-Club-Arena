import { requirePlayableTables, TABLE_READINESS_TIMEOUT } from './support/servingTableReadiness';
import { createClient } from '@supabase/supabase-js';
import { expect, test, type APIRequestContext } from '@playwright/test';
import {
  type CatalogueReader,
  type CatalogueTable,
  type FixtureFormat,
  missingFixtureError,
  PRODUCTION_LACKS_FIXTURE,
  ProductionLacksFixture,
  proveFixtureAbsence,
  readFixtureCatalogue,
} from './support/productionFixture';
import { recordNonVerdict } from './support/nonVerdict';
import {
  certifyDesktopLiveTableLayout,
  DESKTOP_LIVE_TABLE_CAPACITIES,
} from './support/desktopLiveTableLayout';
import { everyStackAgrees, switchByClickingAStack } from './support/liveChipDisplaySwitch';
import { isSpectatorParticipationMutation } from './support/spectatorParticipation';

/**
 * PRODUCTION DESKTOP TABLE LAYOUT, AFTER EVERY PUBLISH (2026-12-17).
 *
 * An isolated spectator opens one live dealing table of every seat count
 * production deals (2 to 9) on the published client, in Desktop Chrome, and
 * measures it at the common desktop sizes (support/desktopLiveTableLayout.ts):
 * every chair on its station and nothing over the board.
 *
 * A seat count production is not dealing right now is a named NON-VERDICT
 * (support/productionFixture.ts), proved against the tables catalogue and the
 * engine; the pre-merge Cobalt matrix in table-proportions.spec.ts still
 * covers it with fixtures. A run in which no seat count was measured fails
 * (scripts/ci/assert-e2e-actually-ran.mjs refuses a file that only skipped).
 *
 * The same spectator then clicks a real stack at a live cash table and a live
 * tournament table (support/liveChipDisplaySwitch.ts, Dan 2026-12-25).
 *
 * Run only by post-deploy-e2e.yml's desktop-table-layout-proof job, which
 * scoped-proofs-after-publish.yml dispatches after every client publish.
 */

const CLUB_ID = process.env.E2E_CLUB_ID || 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const UNION_ID = process.env.E2E_UNION_ID || 'fade0000-0000-0000-0000-000000000001';
const ENGINE_HEALTH_URL = process.env.ENGINE_HEALTH_URL || 'https://engine.smarter.poker/health';
const MAX_GAMEPLAY_SILENCE_MS = 45_000;
const FORMATS: readonly FixtureFormat[] = ['cash', 'mtt', 'spin', 'sng'];

interface Dealing {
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
async function engineDealing(request: APIRequestContext, ids: readonly string[]) {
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
function selectDealingTables(request: APIRequestContext): Promise<Selection> {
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

// A maintenance screen intercepts taps and a parked fleet supplies no
// live layout fixtures. Wait once, before accounts or observations begin.
test.beforeAll(async () => {
  if (process.env.DESKTOP_TABLE_LAYOUT_CERTIFICATION === '1') {
    test.setTimeout(TABLE_READINESS_TIMEOUT);
    await requirePlayableTables();
  }
});

test.describe('production desktop table layout', () => {
  test.skip(
    process.env.DESKTOP_TABLE_LAYOUT_CERTIFICATION !== '1',
    'Run only by the desktop-table-layout-proof job in post-deploy-e2e.yml'
  );
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const capacity of DESKTOP_LIVE_TABLE_CAPACITIES) {
    test(`a live ${capacity}-seat table keeps every chair on its station and the board clear`, async ({
      page,
      request,
    }, testInfo) => {
      test.setTimeout(240_000);
      const mutations: string[] = [];
      await page.route('**/*', async (route) => {
        const req = route.request();
        if (isSpectatorParticipationMutation(req.method(), req.url())) {
          mutations.push(new URL(req.url()).pathname);
          return route.abort();
        }
        return route.continue();
      });

      const picked = await selectDealingTables(request);
      const tables = picked.byCapacity.get(capacity) ?? [];
      const nonVerdict = async (detail: string, evidence: Record<string, unknown>) => {
        await recordNonVerdict(testInfo, {
          title: `desktop ${capacity}-seat live layout`,
          detail: `${detail}; the pre-merge Cobalt matrix still covers this seat count with fixtures`,
          evidence: { capacity, ...evidence },
          tag: `desktop-${capacity}max`,
        });
        test.skip(true, `production is dealing no ${capacity}-seat table right now`);
      };
      if (tables.length === 0) {
        // The selector considered every catalogue table of every format, so
        // only a catalogue that could not be read keeps this red.
        const considered = new Set((picked.catalogue ?? []).map((row) => row.id));
        const proofs = FORMATS.map((format) =>
          proveFixtureAbsence({
            requirement: { format, capacity, minSeated: 2, clubIds: [CLUB_ID, UNION_ID] },
            catalogue: picked.catalogue,
            catalogueError: picked.error,
            certifiable: picked.dealing,
            considered,
          })
        );
        for (const proof of proofs) {
          const error = missingFixtureError(proof, { capacity });
          if (!(error instanceof ProductionLacksFixture)) throw error;
        }
        await nonVerdict(
          `${PRODUCTION_LACKS_FIXTURE} ${capacity}-seat/2+seated/running: ${proofs.map((proof) => proof.detail).join('; ')}`,
          { proofs }
        );
        return;
      }

      // A table can finish between the read and the navigation (a tournament
      // table breaks, a cash game empties). Take the next dealing one.
      const attempts = tables.slice(0, 3);
      const stopped: string[] = [];
      let measured = false;
      for (const candidate of attempts) {
        const response = await page.goto(`table/${candidate.id}`, {
          waitUntil: 'domcontentloaded',
          timeout: 60_000,
        });
        expect(response?.ok(), 'the table document must respond successfully').toBe(true);
        if (/\/auth(?:\/|\?|$)/.test(new URL(page.url()).pathname))
          throw new Error('Production redirected to auth despite the isolated spectator session');
        const moved = page.getByText(
          /This Table Moved, Opening The Live One|This Table Is No Longer Running/
        );
        if (await moved.isVisible().catch(() => false)) {
          stopped.push(candidate.id);
          continue;
        }
        try {
          await certifyDesktopLiveTableLayout(page, testInfo, {
            expectedSeats: capacity,
            tableId: candidate.id,
          });
          measured = true;
          break;
        } catch (error) {
          // Only a table that stopped dealing earns another subject; a layout
          // defect on a table that is still dealing is the verdict.
          const still = await engineDealing(request, [candidate.id]);
          if (still.has(candidate.id)) throw error;
          stopped.push(candidate.id);
        }
      }
      if (!measured) {
        await nonVerdict(
          `${PRODUCTION_LACKS_FIXTURE} ${capacity}-seat/2+seated/running: every dealing table of this seat count stopped dealing before it could be measured (${stopped.join(', ')})`,
          { stopped }
        );
        return;
      }
      expect(mutations, 'the spectator must never take part in the game it measures').toEqual([]);
    });
  }

  for (const kind of ['cash', 'tournament'] as const) {
    test(`a click on a stack at a live ${kind} table switches chips and BB, and back`, async ({
      page,
      request,
    }, testInfo) => {
      test.setTimeout(240_000);
      const mutations: string[] = [];
      await page.route('**/*', async (route) => {
        const req = route.request();
        if (isSpectatorParticipationMutation(req.method(), req.url())) {
          mutations.push(new URL(req.url()).pathname);
          return route.abort();
        }
        return route.continue();
      });
      const picked = await selectDealingTables(request);
      const all = [...picked.byCapacity.values()].flat().sort((a, b) => b.seated - a.seated);
      const ofKind = (wanted: 'cash' | 'tournament') =>
        all.filter((table) => (table.format === 'cash') === (wanted === 'cash'));
      const open = (table: Dealing) =>
        page.goto(`table/${table.id}`, { waitUntil: 'domcontentloaded', timeout: 60_000 });

      const stopped: string[] = [];
      for (const table of ofKind(kind).slice(0, 3)) {
        try {
          await open(table);
          const before = await everyStackAgrees(page, `${kind} table, first look`);
          const other = before === 'BB' ? 'Chips' : 'BB';
          await switchByClickingAStack(page, other, `${kind} table`);
          await page.reload({ waitUntil: 'domcontentloaded' });
          await everyStackAgrees(page, `${kind} table after a reload`, other);
          await switchByClickingAStack(page, before, `${kind} table, clicked again`);
          console.log('LIVE_CHIP_DISPLAY_SWITCH', JSON.stringify({ kind, tableId: table.id }));
          expect(mutations, 'the spectator must never take part in the game').toEqual([]);
          return;
        } catch (error) {
          // Only a table that stopped dealing earns another subject.
          if ((await engineDealing(request, [table.id])).has(table.id)) throw error;
          stopped.push(table.id);
        }
      }
      if (picked.error) throw new Error(`the table catalogue could not be read: ${picked.error}`);
      await recordNonVerdict(testInfo, {
        title: `live ${kind} chips and BB switch`,
        detail: `${PRODUCTION_LACKS_FIXTURE} ${kind}/2+seated/running; the pre-merge browser spec still clicks every figure`,
        evidence: { kind, stopped },
        tag: `chip-display-${kind}`,
      });
      test.skip(true, `production is dealing no ${kind} table right now`);
    });
  }
});
