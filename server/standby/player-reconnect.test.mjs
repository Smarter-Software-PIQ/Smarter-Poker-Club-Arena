import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import {
  observe,
  observeSuccessor,
  HANDSHAKE_BUDGET_MS,
  HANDSHAKE_RETRY_MS,
  WITNESS_BUDGET_MS,
  deadlineCase,
  namedFailure,
  fixtureAuthRequest,
  FIXTURE_AUTH_BUDGET_MS,
  FIXTURE_AUTH_RETRY_MS,
  FIRST_SEAT_BUDGET_MS,
} from './player-reconnect.mjs';

const from = (ms) => Date.now() + ms;

test('the same bearer loses its old transport and observes its seat in a later successor hand', async () => {
  // Node 20 CI and the Node 22 Backup image both exercise a real TCP socket.
  globalThis.WebSocket ??= WebSocket;
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const options = {
    table: 'table',
    user: 'player',
    seat: 3,
    token: 'fixture-session',
    deadline: from(5000),
    url: 'ws://127.0.0.1:' + server.address().port,
  };
  let connections = 0;
  let peer;
  const snapshot = (hand, seat) =>
    JSON.stringify({
      type: 'SNAPSHOT',
      tableId: options.table,
      state: { hand_number: hand, players: [{ user_id: options.user, seat, stack: 100 }] },
    });
  server.on('connection', (socket, request) => {
    connections++;
    peer = socket;
    assert.equal(
      request.headers['sec-websocket-protocol'].replaceAll(' ', ''),
      'bearer,fixture-session'
    );
    socket.send(snapshot(12, 3));
    if (connections === 2) {
      socket.send(snapshot(13, 4));
      socket.send(JSON.stringify({ type: 'DELTA', tableId: options.table }));
      socket.on('message', (data) => {
        assert.equal(JSON.parse(data).type, 'RESYNC');
        socket.send(snapshot(13, 3));
      });
    }
  });
  try {
    await observe({ ...options, predecessor: true, connected: () => peer.close() });
    await observe({ ...options, predecessor: false });
    assert.equal(connections, 2);
  } finally {
    for (const client of server.clients) client.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});

// 2026-11-29, run 46307999770: the copy's auth service answered 500 two minutes
// after a fresh restore and a dealing engine was refused in 14 seconds.
const fakeAuth = (answers) => {
  const state = { calls: 0, waits: 0, clock: 0 };
  const options = {
    fetchImpl: async (_url, init) => {
      state.calls++;
      assert.ok(init.signal, 'every attempt keeps its own timeout');
      const next = answers.length > 1 ? answers.shift() : answers[0];
      if (next === 'drop') throw new Error('connection refused');
      return { ok: next >= 200 && next < 300, status: next };
    },
    wait: async (ms) => {
      state.waits++;
      state.clock += ms;
    },
    now: () => state.clock,
  };
  return { state, options };
};

test('the fixture sign-in outlasts an auth service that is still warming', async () => {
  const { state, options } = fakeAuth([500, 'drop', 503, 200]);
  const response = await fixtureAuthRequest('http://auth/x', { method: 'PUT' }, options);
  assert.equal(response.status, 200);
  assert.equal(state.calls, 4);
  assert.equal(state.waits, 3);
});

test('a real refusal from the auth service is not asked twice', async () => {
  for (const status of [400, 401, 403, 404, 422]) {
    const { state, options } = fakeAuth([status]);
    const response = await fixtureAuthRequest('http://auth/x', { method: 'PUT' }, options);
    assert.equal(response.status, status);
    assert.equal(state.calls, 1);
    assert.equal(state.waits, 0);
  }
});

test('an auth service that never warms is given up on inside the witness wait', async () => {
  const { state, options } = fakeAuth([500]);
  const response = await fixtureAuthRequest('http://auth/x', { method: 'PUT' }, options);
  assert.equal(response.status, 500);
  assert.equal(response.ok, false);
  assert.ok(state.clock < FIXTURE_AUTH_BUDGET_MS);
  assert.equal(state.calls, Math.floor(FIXTURE_AUTH_BUDGET_MS / FIXTURE_AUTH_RETRY_MS));
  // start_player_witness (standby-trials.sh) waits 75 seconds for the witness to connect:
  // the sign-in and the first look at the seat both fit inside it.
  assert.ok(FIXTURE_AUTH_BUDGET_MS + FIRST_SEAT_BUDGET_MS < 75000);
  const dropped = fakeAuth(['drop']);
  const none = await fixtureAuthRequest('http://auth/x', { method: 'PUT' }, dropped.options);
  assert.deepEqual(none, { ok: false, status: 0 });
});

// 2026-12-07, run 47763676598: the swap passed and the witness said only
// "player snapshot deadline" 43 minutes later. It now names its case.
async function deadlineOf({ predecessor = false, frames }) {
  globalThis.WebSocket ??= WebSocket;
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  server.on('connection', (socket) => {
    for (const frame of frames) socket.send(JSON.stringify(frame));
  });
  try {
    await observe({
      table: 'table-secret-id',
      user: 'user-secret-id',
      seat: 3,
      token: 'fixture-session',
      predecessor,
      connected: () => {},
      deadline: from(400),
      url: 'ws://127.0.0.1:' + server.address().port,
    });
    return null;
  } catch (error) {
    return error.message;
  } finally {
    for (const client of server.clients) client.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
}
const frame = (hand, players) => ({
  type: 'SNAPSHOT',
  tableId: 'table-secret-id',
  state: { hand_number: hand, players, board: ['As', 'Kd'] },
});
const me = { user_id: 'user-secret-id', seat: 3, stack: 100 };
const other = { user_id: 'someone-else', seat: 3, stack: 100 };

test('the deadline names which case it saw', async () => {
  assert.equal(
    await deadlineOf({ frames: [{ type: 'SNAPSHOT', tableId: 'another-table', state: {} }] }),
    'player snapshot deadline: successor sent no snapshot for the table'
  );
  assert.equal(
    await deadlineOf({ frames: [frame(12, [other]), frame(13, [])] }),
    'player snapshot deadline: the player was not at the seat on the successor (0 of 2 snapshots)'
  );
  assert.equal(
    await deadlineOf({ frames: [frame(12, [me]), frame(12, [me])] }),
    'player snapshot deadline: seat recovered, the table dealt no further hand (2 of 2 snapshots), the table sent no update'
  );
  assert.equal(
    await deadlineOf({
      frames: [frame(12, [me]), { type: 'DELTA', tableId: 'table-secret-id' }],
    }),
    'player snapshot deadline: seat recovered, the table dealt no further hand (1 of 1 snapshots), the table kept sending updates'
  );
  assert.equal(
    await deadlineOf({ frames: [frame(12, [me]), frame(13, [other])] }),
    'player snapshot deadline: seat recovered, then the player was no longer at the seat (1 of 2 snapshots)'
  );
  assert.equal(
    await deadlineOf({ predecessor: true, frames: [frame(12, [other])] }),
    'player snapshot deadline: the player was not at the seat on the predecessor (0 of 1 snapshots)'
  );
  assert.equal(
    await deadlineOf({ predecessor: true, frames: [frame(12, [me])] }),
    'player snapshot deadline: seat seen on the predecessor, its connection never closed'
  );
});

test('no deadline message carries a bearer, an id or snapshot content', async () => {
  const cases = [
    [frame(12, [other])],
    [frame(12, [me]), frame(13, [other])],
    [frame(12, [me])],
    [],
  ];
  for (const frames of cases) {
    const message = await deadlineOf({ frames });
    assert.match(message, /^player snapshot deadline: /);
    assert.doesNotMatch(message, /secret|fixture-session|someone-else|As|Kd|stack|\{|\[/);
  }
  for (const predecessor of [true, false])
    for (const proved of [true, false])
      for (const lastSeated of [true, false])
        assert.match(
          deadlineCase({ predecessor, proved, lastSeated, tableSnapshots: 4, seatedSnapshots: 2 }),
          /^player snapshot deadline: [a-z ,]+( \(2 of 4 snapshots\))?[a-z ,]*$/
        );
});

test('only a named failure leaves the witness; anything else is reduced to its class', () => {
  assert.equal(
    namedFailure(Error('player snapshot deadline: successor sent no snapshot for the table')),
    'player snapshot deadline: successor sent no snapshot for the table'
  );
  assert.equal(namedFailure(Error('successor unavailable')), 'successor unavailable');
  let parse;
  try {
    JSON.parse('{"hole_cards":["As","Kd"],,}');
  } catch (error) {
    parse = error;
  }
  assert.equal(namedFailure(parse), 'unexpected SyntaxError');
  assert.equal(namedFailure(Error('token eyJhbGciOi.secret')), 'unexpected Error');
  assert.equal(namedFailure(undefined), 'unexpected Error');
});

// 2026-12-23: the engine sends one snapshot on connecting. A player missing from
// that one frame was never looked for again and the build was refused.
async function firstLook({ later, budgetMs }) {
  globalThis.WebSocket ??= WebSocket;
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  let asked = 0;
  let connected = 0;
  server.on('connection', (socket) => {
    socket.send(JSON.stringify(frame(12, [other])));
    socket.on('message', (data) => {
      if (JSON.parse(data).type !== 'RESYNC') return;
      asked++;
      socket.send(JSON.stringify(frame(12, later)));
    });
  });
  let message = null;
  try {
    await observe({
      table: 'table-secret-id',
      user: 'user-secret-id',
      seat: 3,
      token: 'fixture-session',
      predecessor: true,
      connected: () => {
        connected++;
        for (const client of server.clients) client.terminate();
      },
      deadline: from(5000),
      firstSeatBudgetMs: budgetMs,
      firstSeatResyncMs: 20,
      url: 'ws://127.0.0.1:' + server.address().port,
    });
  } catch (error) {
    message = error.message;
  } finally {
    for (const client of server.clients) client.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
  return { asked, connected, message };
}

test('the first look is asked for again until the seat is seen, then left alone', async () => {
  const seen = await firstLook({ later: [me], budgetMs: 2000 });
  assert.equal(seen.message, null);
  assert.equal(seen.connected, 1);
  assert.equal(seen.asked, 1);
});

test('a seat never seen ends at its own limit and says so', async () => {
  const never = await firstLook({ later: [other], budgetMs: 200 });
  assert.equal(never.connected, 0);
  assert.ok(never.asked >= 2);
  assert.match(
    never.message,
    /^player snapshot deadline: the player was not at the seat on the predecessor \(0 of \d+ snapshots\)$/
  );
});

// 2026-12-31, run 52970549144: the engine turned one handshake away, which it does
// for a table that is not ready yet, and a build whose swap had passed was refused.
async function successor({ statuses = [], onConnection, retry = {} }) {
  globalThis.WebSocket ??= WebSocket;
  const http = createServer();
  const sockets = new WebSocketServer({ noServer: true });
  let asked = 0;
  http.on('upgrade', (request, socket, head) => {
    const status = statuses[Math.min(asked, statuses.length - 1)];
    asked++;
    if (status) {
      socket.end(
        'HTTP/1.1 ' + status + ' Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'
      );
      return;
    }
    sockets.handleUpgrade(request, socket, head, onConnection);
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  try {
    const refused = await observeSuccessor(
      {
        table: 'table-secret-id',
        user: 'user-secret-id',
        seat: 3,
        token: 'fixture-session',
        deadline: from(5000),
        url: 'ws://127.0.0.1:' + http.address().port,
      },
      { budgetMs: 2000, retryMs: 10, ...retry }
    );
    return { asked, refused, message: null };
  } catch (error) {
    return { asked, refused: null, message: error.message };
  } finally {
    for (const client of sockets.clients) client.terminate();
    http.closeAllConnections();
    await new Promise((resolve) => http.close(resolve));
  }
}
const dealsOn = (socket) => {
  socket.send(JSON.stringify(frame(12, [me])));
  socket.send(JSON.stringify(frame(13, [me])));
};

test('a handshake the successor refuses at first is asked again, and counted', async () => {
  const seen = await successor({ statuses: [404, 503, null], onConnection: dealsOn });
  assert.deepEqual(seen, { asked: 3, refused: 2, message: null });
});

test('a successor that takes the player back at once reports no refusal', async () => {
  const seen = await successor({ statuses: [null], onConnection: dealsOn });
  assert.deepEqual(seen, { asked: 1, refused: 0, message: null });
});

test('a successor that never takes the player back is still refused, by name', async () => {
  const never = await successor({ statuses: [503], retry: { budgetMs: 100 } });
  assert.ok(never.asked >= 2);
  assert.match(never.message, /^successor refused the connection before the handshake, \d+ times$/);
  assert.equal(namedFailure(Error(never.message)), never.message);
});

test('a connection that opened and then dropped is never tried again', async () => {
  for (const before of [[], [frame(12, [me])]]) {
    const dropped = await successor({
      statuses: [null],
      onConnection: (socket) => {
        for (const sent of before) socket.send(JSON.stringify(sent));
        // The answer to a ping proves the player's side is open.
        socket.once('pong', () => socket.terminate());
        socket.ping();
      },
    });
    assert.equal(dropped.asked, 1);
    assert.match(
      dropped.message,
      /^(Backup table socket error|socket closed before player snapshot)$/
    );
  }
});

// Node 24 reports a dropped connection as an error before the close; Node 22 only
// closes. A scripted socket gives the error on either.
test('an error after the connection opened is not a refused handshake', async () => {
  const real = globalThis.WebSocket;
  let asked = 0;
  globalThis.WebSocket = class {
    constructor() {
      asked++;
      queueMicrotask(() => {
        this.onopen?.();
        this.onerror?.();
      });
    }
    send() {}
    close() {}
  };
  try {
    await assert.rejects(
      observeSuccessor(
        { table: 't', user: 'u', seat: 3, token: 'x', deadline: from(5000), url: 'ws://x' },
        { budgetMs: 200, retryMs: 10 }
      ),
      /^Error: Backup table socket error$/
    );
    assert.equal(asked, 1);
  } finally {
    globalThis.WebSocket = real;
  }
});

test('the handshake wait fits inside the break and the witness budget', () => {
  assert.ok(HANDSHAKE_RETRY_MS < HANDSHAKE_BUDGET_MS);
  assert.ok(HANDSHAKE_BUDGET_MS < 300000);
  assert.ok(HANDSHAKE_BUDGET_MS < WITNESS_BUDGET_MS);
});
