// Manual only, through the isolated cash fixture lifecycle:
// SUPABASE_URL and the normal certification credentials must be configured.
// node scripts/ci/certify-rabbit-hunt.mjs --river-peel
// A real shuffle can leave a player drawing dead. Never redeal for a pass.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { finishWitness, foldWitness } from './cash-fixture-stop.mjs';

function observeRiver() {
  const proof = { drag: null, moved: null, released: null, face: null, early: false, up: null };
  window.riverFixtureProof = proof;
  for (const type of ['pointerup', 'pointercancel'])
    document.addEventListener(
      type,
      () => {
        proof.up ??= Date.now();
      },
      true
    );
  function read() {
    const popup = document.querySelector('.river-peel');
    const card = document.querySelectorAll('.community-cards__card')[4];
    if (popup && !card) proof.early = true;
    if (!card) return;
    if (popup?.dataset.state === 'drag') {
      proof.drag ??= Date.now();
      if (popup.dataset.moving === 'on' && Number(popup.style.getPropertyValue('--peel')) > 0.08)
        proof.moved ??= Date.now();
    }
    if (popup?.dataset.state === 'released') proof.released ??= Date.now();
    const alt = card.querySelector('.card-image:not(.card-image--back) img')?.alt;
    if (alt) proof.face ??= { alt, at: Date.now() };
  }
  new MutationObserver(read).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-state', 'data-moving', 'data-rs-hold'],
  });
  setInterval(read, 25);
}

export async function runRiverCase({
  tableId,
  clubId,
  players,
  stop,
  svc,
  rpc,
  engine,
  sleep,
  step,
  scratch,
  origin,
  browserId,
  buyIn,
}) {
  const { chromium } = await import('playwright');
  const { default: patch } = await import('fast-json-patch');
  const { build } = await import('esbuild');
  const terms = join(scratch, 'terms.mjs');
  await build({
    entryPoints: ['tests/e2e/support/ensureAcceptedTerms.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: terms,
  });
  const { ensureAcceptedTerms } = await import(pathToFileURL(terms).href);
  const roles = ['A', 'B', 'C', 'D', 'owner'];
  const roleOf = (id) => roles.find((r) => players[r].userId === id);
  const members = await svc('club_members?club_id=eq.' + clubId + '&select=user_id');
  if (!Array.isArray(members) || members.length !== 5 || members.some((m) => !roleOf(m.user_id)))
    throw Error('River club is not isolated');
  const browser = await chromium.launch();
  const pages = {},
    states = {},
    rivers = {};
  const wait = async (fn) => {
    const until = Date.now() + 60000;
    while (Date.now() < until) {
      if (stop.draining) throw Error('Fixture is retiring');
      if (await fn()) return;
      await sleep(25);
    }
    throw Error('Timed out waiting for live river fixture');
  };
  let first, second;
  try {
    await Promise.all(
      roles.map(async (role) => {
        const who = players[role];
        const ctx = await browser.newContext({
          viewport: { width: 1280, height: 850 },
          storageState: {
            cookies: [],
            origins: [
              {
                origin,
                localStorage: [
                  { name: 'ca_device_id', value: browserId(who.userId) },
                  {
                    name: 'smarter-poker-auth',
                    value: JSON.stringify({
                      access_token: who.token,
                      refresh_token: who.refresh,
                      token_type: 'bearer',
                      expires_in: 3600,
                      expires_at: Math.floor(Date.now() / 1000) + 3600,
                      user: who.user,
                    }),
                  },
                  { name: 'club_arena_welcome_accepted', value: 'true' },
                ],
              },
            ],
          },
        });
        const page = (pages[role] = await ctx.newPage());
        page.on('websocket', (ws) => {
          if (!ws.url().includes(tableId) && !ws.url().includes('/ws/multi')) return;
          ws.on('framereceived', ({ payload }) => {
            try {
              const m = JSON.parse(payload);
              if (m.tableId !== tableId) return;
              if (m.type === 'SNAPSHOT') states[role] = m.state;
              if (m.type === 'DELTA' && states[role])
                states[role] = patch.applyPatch(
                  structuredClone(states[role]),
                  m.patch,
                  false
                ).newDocument;
              if (states[role]?.community_cards?.length === 5) rivers[role] ??= Date.now();
            } catch {
              /* Wait for a fresh snapshot or fail the bounded wait. */
            }
          });
        });
        await page.goto(origin + '/hub/club-arena/table/' + tableId, {
          waitUntil: 'domcontentloaded',
        });
        await ensureAcceptedTerms(page);
        await page.evaluate(observeRiver);
      })
    );
    await wait(() => roles.every((r) => states[r]));
    const table = (await svc('tables?id=eq.' + tableId + '&select=min_buy_in,max_buy_in'))[0];
    const min = buyIn({ minBuyIn: table?.min_buy_in });
    if (min >= 8 || table.max_buy_in < 8) throw Error('No covering stack available');
    for (const [i, role] of roles.slice(0, 4).entries()) {
      if (stop.draining) throw Error('Fixture is retiring');
      const result = await stop.seat(() =>
        rpc(players[role].token, 'atomic_table_buyin', {
          p_user_id: players[role].userId,
          p_table_id: tableId,
          p_seat_number: i + 1,
          p_amount: i < 2 ? min : 8,
          p_auto_rebuy: false,
          p_club_id: clubId,
          p_idempotency_key: randomUUID(),
        })
      );
      if (result.status >= 300 || result.body?.error) throw Error('Seat refused');
    }
    const act = async (state, role, action) => {
      if (stop.draining || !role || role === 'owner') throw Error('Invalid fixture actor');
      const out = await engine(players[role].token, '/action', {
        tableId,
        action,
        actionContext: state.action_context,
        idempotencyKey: randomUUID(),
      });
      if (!out.body?.success) throw Error('Fixture action refused');
    };
    const moves = [
      ['D', 'fold'],
      ['A', 'all_in'],
      ['B', 'all_in'],
      ['C', 'call'],
    ];
    for (const [role, action] of moves) {
      await wait(
        () => states.owner?.current_player === players[role].userId && states.owner.action_context
      );
      const state = states.owner;
      first ??= Number(state.hand_number);
      if (
        Number(state.hand_number) !== first ||
        state.stage !== 'preflop' ||
        state.players.length !== 4 ||
        state.players.some((p) => !roleOf(p.user_id))
      )
        throw Error('Unexpected opening deal');
      await sleep(600);
      await act(state, role, action);
    }
    await wait(() => roles.every((r) => rivers[r]));
    const live = states.owner.players;
    const seat = (role) => live.find((p) => p.user_id === players[role].userId);
    step(
      'two short stacks and one covering call',
      seat('A')?.is_all_in &&
        seat('B')?.is_all_in &&
        seat('C')?.stack === 8 - min &&
        seat('D')?.is_folded
    );
    const active = roles.slice(0, 3);
    await Promise.all(
      active.map(async (r, i) => {
        const page = pages[r];
        const popup = page.locator('.river-peel[data-state="drag"]');
        const box = await popup.boundingBox({ timeout: 1500 }).catch(() => null);
        if (!box) return; // Drawing dead is possible. Still stop on the timing witness.
        const y = box.y + box.height / 2;
        await page.mouse.move(box.x + box.width * 0.05, y);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width * (0.32 + i * 0.05), y, { steps: 3 });
      })
    );
    // No screenshots, history reads, or pointer release can delay the stop.
    // No action on the timing witness hand until the owner has fenced dealing.
    await wait(() => Number(states.owner?.hand_number) > first && states.owner.stage === 'preflop');
    second = Number(states.owner.hand_number);
    const [target, next] = await finishWitness(
      stop,
      () =>
        foldWitness(
          second,
          () => states.owner,
          (state) => act(state, roleOf(state.current_player), 'fold'),
          sleep
        ),
      svc,
      tableId,
      first,
      second
    );
    step('exactly two completed hands after seat exit', true, { first, second });
    const gap = Date.parse(next.started_at) - Date.parse(target.ended_at);
    const planned = next.cadence?.hold_ms + next.cadence?.rest_ms;
    step('the next deal is on schedule', gap >= planned && gap <= planned + 250, {
      first,
      second,
      gap,
      planned,
      cadence: next.cadence,
    });
    const proof = await Promise.all(
      roles.map((r) => pages[r].evaluate(() => window.riverFixtureProof))
    );
    const peeling = proof.slice(0, 3);
    const overlap = peeling.every((p) => p.released && p.moved)
      ? Math.max(
          0,
          Math.min(...peeling.map((p) => p.released)) - Math.max(...peeling.map((p) => p.moved))
        )
      : 0;
    step(
      'three simultaneous peels through automatic reveal',
      overlap > 0 &&
        peeling.every(
          (p, i) =>
            p.moved &&
            p.drag &&
            (!p.up || p.up > p.released) &&
            Math.abs(p.released - rivers[active[i]] - 3000) < 150
        ),
      { overlap, proof }
    );
    step(
      'normal river for folded player and spectator',
      proof.every((p) => !p.early && p.face && p.face.alt === proof[0].face?.alt) &&
        proof.slice(3).every((p, i) => !p.drag && p.face.at - rivers[roles[i + 3]] < 1000)
    );
  } finally {
    try {
      await stop.drain();
    } finally {
      await browser.close();
    }
  }
}
