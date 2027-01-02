// Private certification tables only. The dealer honors adminPause at the next
// boundary. Pausing after a fold races the dealer and is already too late.
import { cleanupOnce } from './certification-run-cleanup.mjs';

export function cashFixtureStop({ tableId, owner, players, engine, svc, timeoutMs, sleep, step }) {
  const byId = new Map(players.map((p) => [p.userId, p]));
  if (
    !tableId ||
    !owner?.token ||
    !players.length ||
    byId.size !== players.length ||
    players.some((p) => !p.userId || !p.token || p.userId === owner.userId)
  )
    throw Error('Invalid cash fixture roster');
  let draining = false;
  let used = false;
  const pending = new Set();
  function seat(buyIn) {
    if (draining) throw Error('Fixture is retiring');
    used = true;
    const request = Promise.resolve().then(buyIn);
    pending.add(request);
    return request.finally(() => pending.delete(request));
  }
  const pause = cleanupOnce(async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const result = await engine(
          owner.token,
          '/admin/pause',
          { tableId, reason: 'Certification final hand' },
          2000
        );
        if (result.status === 200 && result.body?.success === true) return true;
      } catch {
        /* Repeating a table pause is idempotent. */
      }
    }
    // A missing acknowledgement cannot justify another action. Park the
    // players independently and let the normal leave path resolve the hand.
    await Promise.allSettled(
      players.map((p) => engine(p.token, '/sitout', { tableId, sitOut: true }, 2500))
    );
    return false;
  });
  const arm = async () => {
    used = true;
    if (!(await pause())) throw Error('Final deal pause was not acknowledged');
  };
  const retire = cleanupOnce(async () => {
    const seats = async () => {
      const rows = await svc(
        'table_seats?table_id=eq.' +
          tableId +
          '&left_at=is.null&select=user_id,seat_number,occupancy_id'
      );
      if (
        !Array.isArray(rows) ||
        rows.some(
          (row) => !byId.has(row.user_id) || !row.occupancy_id || !Number.isInteger(row.seat_number)
        )
      )
        throw Error('Unexpected or unreadable cash fixture seats');
      return rows;
    };
    // Nobody was ever sent to this table (a run of one part of the club) and nobody is in it: there is no
    // dealing to pause, and the engine may not even have it open.
    if (!used && !(await seats()).length) return;
    const paused = await pause();
    await Promise.allSettled([...pending]);
    const until = Date.now() + timeoutMs;
    const accepted = new Set();
    let remaining;
    do {
      remaining = await seats();
      if (!remaining.length) break;
      await Promise.allSettled(
        remaining
          .filter((row) => !accepted.has(row.occupancy_id))
          .map(async (row) => {
            const out = await engine(
              byId.get(row.user_id).token,
              '/leave-occupancy',
              {
                tableId,
                seatNumber: row.seat_number,
                occupancyId: row.occupancy_id,
              },
              5000
            );
            if (out.body?.success === true) accepted.add(row.occupancy_id);
          })
      );
      await sleep(500);
    } while (Date.now() < until);
    if (remaining.length) remaining = await seats();
    step('dealing paused before cash fixture retirement', paused);
    if (remaining.length) throw Error('Cash fixture still seated at retirement deadline');
  });
  function drain() {
    draining = true;
    return retire();
  }
  return {
    arm,
    seat,
    drain,
    get draining() {
      return draining;
    },
  };
}

export async function assertFixtureHands(svc, tableId, expected) {
  // Only after the last seat has actually left. Hand numbers are global and
  // need not be consecutive. An extra deal must fail even if it later folded.
  const rows = await svc(
    'hand_history?table_id=eq.' +
      tableId +
      '&select=hand_number,started_at,ended_at,cadence&order=started_at.asc'
  );
  if (
    !Array.isArray(rows) ||
    !expected.length ||
    rows.length !== expected.length ||
    rows.some((row, i) => !row.ended_at || Number(row.hand_number) !== expected[i])
  )
    throw Error('Unexpected hand history at cash fixture retirement');
  return rows;
}

// The second hand is evidence of the next deal. Closing its action first
// used to leave a full table able to start a third hand during evidence reads.
export async function finishWitness(stop, fold, svc, tableId, first, second) {
  try {
    await stop.arm();
    await fold();
  } finally {
    await stop.drain();
  }
  return assertFixtureHands(svc, tableId, [first, second]);
}

// The player who won the all-in can still be seated alongside the covering
// caller and the folded blind. A single fold only ends a heads-up deal.
export async function foldWitness(hand, read, fold, sleep) {
  const acted = new Set();
  const until = Date.now() + 12000;
  while (Date.now() < until) {
    const state = read();
    if (Number(state.hand_number) !== hand) throw Error('Another hand started while paused');
    if (state.stage !== 'preflop') {
      if (!acted.size) throw Error('Missed the timing witness');
      return;
    }
    const actor = state.current_player;
    if (actor && state.action_context && !acted.has(actor)) {
      if (acted.size >= 3) throw Error('Too many witness actors');
      acted.add(actor);
      await fold(state);
    } else {
      await sleep(25);
    }
  }
  throw Error('Witness hand did not finish before retirement');
}
