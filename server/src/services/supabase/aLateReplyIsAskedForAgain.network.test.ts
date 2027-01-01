/**
 * The ask-again rule over real sockets and a real clock. The law beside this
 * file fakes both; this holds a reply the way the gateway did on December 25.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({ fetches: [] as Array<typeof fetch> }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, options: { global: { fetch: typeof fetch } }) => {
    captured.fetches.push(options.global.fetch);
    return {};
  },
}));
vi.mock('../errorReporter.js', () => ({ reportError: vi.fn() }));

import './client.js';
import {
  lateReplyTotals,
  resetLateReplyTotalsForTests,
  runAsATablesOwnLoop,
} from './lateReplyAskAgain.js';

let server: Server;
let base = '';
let held: ServerResponse[] = [];
let bodies: string[] = [];
/** How the server answers the nth request; undefined holds it for ever. */
let answers: Array<string | undefined> = [];

beforeAll(async () => {
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const answer = answers[bodies.push(body) - 1];
      if (answer === undefined) held.push(response);
      else response.writeHead(200, { 'content-type': 'application/json' }).end(answer);
    });
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/rest/v1`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((closed) => server.close(closed));
});
beforeEach(() => {
  held = [];
  bodies = [];
  resetLateReplyTotalsForTests();
});

async function timed(work: () => Promise<Response>) {
  const from = performance.now();
  const text = await (await work()).text();
  return { text, ms: performance.now() - from };
}

it('a hand save held by the gateway is answered by its copy, with the same bytes', async () => {
  const saved = '{"success":true,"atomic_hand_commit":true,"replay":true}';
  answers = [undefined, saved];
  const got = await timed(() =>
    captured.fetches[0](`${base}/rpc/fn_ca_commit_hand_submission`, {
      method: 'POST',
      body: '{"p_submission_id":"one"}',
    })
  );
  expect(got.text).toBe(saved);
  expect(got.ms).toBeGreaterThan(900);
  expect(got.ms).toBeLessThan(4_000);
  expect(bodies).toEqual(['{"p_submission_id":"one"}', '{"p_submission_id":"one"}']);
  expect(lateReplyTotals()).toMatchObject({ asked: 1, copy_won: 1 });
}, 20_000);

it("a cash table's roster read survives two lost replies in a row", async () => {
  answers = [undefined, undefined, '[{"id":1}]'];
  const got = await timed(() =>
    runAsATablesOwnLoop(() => captured.fetches[0](`${base}/table_seats?select=id`))
  );
  expect(got.text).toBe('[{"id":1}]');
  expect(got.ms).toBeGreaterThan(2_400);
  expect(got.ms).toBeLessThan(6_000);
  expect(held).toHaveLength(2);
}, 20_000);
