// Manual only, through the isolated cash fixture lifecycle:
// SUPABASE_URL and the normal certification credentials must be configured.
// node scripts/ci/certify-rabbit-hunt.mjs --river-peel
// A real shuffle can leave a player drawing dead. Never redeal for a pass.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { finishWitness, foldWitness } from './cash-fixture-stop.mjs';

// Keep every context alive until all bounded startup checks have finished.
export async function settleRiverBrowsers(tasks) {
  const results = await Promise.allSettled(tasks);
  const failure = results.find((result) => result.status === 'rejected');
  if (failure) throw failure.reason;
}

// The two short stacks can differ. B and the covering caller contest the side pot.
// Evaluate the public, tabled field after seat exit. Never use the actual
// winning card to infer who could have won on the turn.
export function riverExpectations(row, ids, { evaluateHand, compareHands, cardWords }, sidePot = false) {
  const card = (raw) => {
    const value = typeof raw === 'string' ? raw : String(raw?.rank) + raw?.suit;
    const match = /^([2-9TJQKA])(clubs|diamonds|hearts|spades)$/.exec(value);
    if (!match) throw Error('Unreadable river fixture card');
    return { rank: match[1], suit: match[2] };
  };
  if (ids.length !== 3 || new Set(ids).size !== 3 || row?.board?.length !== 5)
    throw Error('Incomplete river fixture field');
  const board = row.board.map(card);
  const hands = ids.map((id) => {
    const hand = row.hole_cards?.[id];
    if (!Array.isArray(hand) || hand.length !== 2) throw Error('Missing tabled holding');
    return hand.map(card);
  });
  const known = new Set([...board, ...hands.flat()].map((c) => c.rank + c.suit));
  if (known.size !== 11) throw Error('Duplicate river fixture card');
  const last = board.pop();
  known.delete(last.rank + last.suit);
  const shares = hands.map(() => new Set());
  for (const suit of ['clubs', 'diamonds', 'hearts', 'spades']) {
    for (const rank of '23456789TJQKA') {
      if (known.has(rank + suit)) continue;
      const runout = [...board, { rank, suit }];
      const scores = hands.map((hand) => evaluateHand(hand, runout));
      const winners = scores.map((a) => scores.every((b) => compareHands(a, b) >= 0));
      const count = winners.filter(Boolean).length;
      if (!count) throw Error('No winning river share');
      const side = sidePot ? compareHands(scores[1], scores[2]) : 0;
      winners.forEach((won, i) => {
        // Six units per pot represents halves and thirds without rounding.
        const mainShare = won ? 6 / count : 0;
        const sideShare = !sidePot || i === 0 ? 0 : side === 0 ? 3 :
          (i === 1 ? side > 0 : side < 0) ? 6 : 0;
        shares[i].add(mainShare * 10 + sideShare);
      });
    }
  }
  return {
    face: cardWords(last),
    eligibility: shares.map((s) => (s.size > 1 ? 'peel' : s.has(0) ? 'dead' : 'fixed')),
  };
}

export function riverEvidence(proof, wire, expected) {
  const viewers = [...expected.eligibility, 'folded', 'spectator'];
  // Array.every skips sparse entries. Each role must have an explicit
  // classification, a wire clock and a browser observation.
  if (proof.length !== 5 || wire.length !== 5 || viewers.length !== 5 ||
      viewers.some((role, i) => !proof[i] || !Number.isSafeInteger(wire[i]) || wire[i] <= 0 ||
        (i < 3 && !['peel', 'dead', 'fixed'].includes(role))))
    throw Error('Missing river viewer evidence');
  const peeling = proof.filter((_, i) => viewers[i] === 'peel');
  const overlap =
    peeling.length && peeling.every((p) => p.released && p.moved)
      ? Math.max(
          0,
          Math.min(...peeling.map((p) => p.released)) - Math.max(...peeling.map((p) => p.moved))
        )
      : 0;
  const original = proof.every((p) => p.face?.alt === expected.face && !p.early);
  const automatic =
    overlap > 0 &&
    proof.every(
      (p, i) =>
        viewers[i] !== 'peel' ||
        !!(
          p.drag &&
          p.moved >= p.drag &&
          p.moved < p.released &&
          (!p.up || p.up > p.released) &&
          p.face?.at >= p.released &&
          Math.abs(p.released - wire[i] - 3000) < 150
        )
    );
  // Wire is stamped in the runner and paint in the browser. CDP can deliver
  // its event a few milliseconds later than the page observed the card.
  const normal = proof.every(
    (p, i) =>
      viewers[i] === 'peel' ||
      (!p.drag && !p.released && !p.moved && Math.abs(p.face?.at - wire[i]) < 1000)
  );
  return {
    viewers,
    original,
    automatic,
    normal,
    overlap,
    eligible: peeling.length,
    simultaneous: peeling.length === 3 && automatic && original && normal,
  };
}

// A locked pot proves the ordinary board only. Do not emit a successful
// automatic reveal case for an empty set of gestures (#63765959).
export function recordRiverEvidence(step, proof, wire, expected) {
  const evidence = riverEvidence(proof, wire, expected);
  const { eligible, viewers, overlap } = evidence;
  step('original river for all five viewers with no premature face', evidence.original);
  step(`ordinary runout for ineligible viewers (${eligible}/3 eligible to peel)`,
    evidence.normal, { viewers, wire, proof });
  if (eligible > 0) {
    step(`automatic reveal during held peels (${eligible}/3 eligible)`,
      evidence.automatic, { overlap, releasedAfterMs: proof.slice(0, 3).map((p, i) =>
        viewers[i] === 'peel' && p.released ? p.released - wire[i] : null) });
  }
  return { threeWay: evidence.simultaneous };
}

function observeRiver() {
  const proof = { drag: null, moved: null, released: null, face: null, early: false, up: null };
  window.riverFixtureProof = proof;
  for (const type of ['pointerup', 'pointercancel'])
    document.addEventListener(
      type,
      () => {
        if (proof.drag) proof.up ??= Date.now();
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
    const face = card.querySelector('.card-image:not(.card-image--back)');
    const alt = face?.querySelector('img')?.alt || face?.getAttribute('aria-label');
    if (
      popup?.dataset.state === 'drag' &&
      (face || popup.querySelector('.card-image:not(.card-image--back)'))
    )
      proof.early = true;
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
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        export { ensureAcceptedTerms } from './tests/e2e/support/ensureAcceptedTerms.ts';
        export { evaluateHand, compareHands } from './server/src/engine/PokerEngine.ts';
        export { cardWords } from './src/utils/cardWords.ts';
      `,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile: terms,
  });
  const helpers = await import(pathToFileURL(terms).href);
  const roles = ['A', 'B', 'C', 'D', 'owner'];
  const roleOf = (id) => roles.find((r) => players[r].userId === id);
  const members = await svc('club_members?club_id=eq.' + clubId + '&select=user_id');
  if (
    !Array.isArray(members) ||
    members.length !== 5 ||
    new Set(members.map((m) => m.user_id)).size !== 5 ||
    members.some((m) => !roleOf(m.user_id))
  )
    throw Error('River club is not isolated');
  const browser = await chromium.launch();
  const pages = {},
    states = {},
    rivers = {},
    deadlines = {},
    fields = {};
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
    await settleRiverBrowsers(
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
              if (states[role]?.community_cards?.length === 5 && !rivers[role]) {
                rivers[role] = Date.now();
                deadlines[role] = states[role].river_deadline_ms;
                fields[role] = states[role].river_claimants;
              }
            } catch {
              /* Wait for a fresh snapshot or fail the bounded wait. */
            }
          });
        });
        await page.goto(origin + '/hub/club-arena/table/' + tableId, {
          waitUntil: 'domcontentloaded',
        });
        await helpers.ensureAcceptedTerms(page);
        await page.evaluate(observeRiver);
      })
    );
    await wait(() => roles.every((r) => states[r]));
    const table = (await svc('tables?id=eq.' + tableId + '&select=min_buy_in,max_buy_in'))[0];
    const min = buyIn({ minBuyIn: table?.min_buy_in });
    // Give B a larger all-in than A within the same fixed funding.
    const secondStack = min + 1;
    if (secondStack >= 8 || table.max_buy_in < 8) throw Error('No covering stack available');
    for (const [i, role] of roles.slice(0, 4).entries()) {
      if (stop.draining) throw Error('Fixture is retiring');
      const result = await stop.seat(() =>
        rpc(players[role].token, 'atomic_table_buyin', {
          p_user_id: players[role].userId,
          p_table_id: tableId,
          p_seat_number: i + 1,
          p_amount: [min, secondStack, 8, 8][i],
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
        Math.round(seat('C')?.stack * 100) === Math.round((8 - secondStack) * 100) &&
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
    const history = await svc(
      'hand_history?table_id=eq.' +
        tableId +
        '&hand_number=eq.' +
        first +
        '&select=board,hole_cards'
    );
    if (!Array.isArray(history) || history.length !== 1) throw Error('Missing settled river hand');
    const expected = riverExpectations(
      history[0],
      active.map((role) => players[role].userId),
      helpers,
      true
    );
    const wire = roles.map((r) => rivers[r]);
    const deadline = deadlines.A;
    const expectedIds = active.map((r) => players[r].userId);
    step('one dealer deadline, three-way main pot and two-way side pot across all five connections',
      Number.isSafeInteger(deadline) && deadline > 0 && roles.every((r) => deadlines[r] === deadline &&
        fields[r]?.length === 2 &&
        fields[r].some(pot => pot.length === 3 && expectedIds.every(id => pot.includes(id))) &&
        fields[r].some(pot => pot.length === 2 && expectedIds.slice(1).every(id => pot.includes(id)))),
      {deadline});

    return recordRiverEvidence(step, proof, wire, expected);
  } finally {
    try {
      await stop.drain();
    } finally {
      await browser.close();
    }
  }
}
