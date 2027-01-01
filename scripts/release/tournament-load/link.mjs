#!/usr/bin/env node
/**
 * The distance between the engine and its database (tournament load check).
 *
 * In production every engine call crosses the country to PostgREST and back.
 * On one machine that trip costs nothing, so a hand that waits for a call it
 * should have sent earlier looks instant. That is how the December 24 release
 * passed every gate. This forwards /rest/v1 to a local PostgREST and holds each
 * call for the round trip, half on the way in and half on the way out.
 *
 * SIGUSR2 plays the gateway stall of December 25, 9:49:50 PM Central: for 12
 * seconds the database answers everything and every third answer is lost on the
 * way back. It arrives after the engine's 15 second deadline, as they did then.
 *
 * Usage: link.mjs <listen port> <postgrest url> <round trip ms>
 */
import http from 'node:http';

const [port, target, roundTrip] = [
  Number(process.argv[2]),
  new URL(process.argv[3]),
  Number(process.argv[4]),
];
if (!Number.isInteger(port) || !Number.isFinite(roundTrip) || roundTrip < 0) {
  throw new Error('usage: link.mjs <listen port> <postgrest url> <round trip ms>');
}
const PREFIX = '/rest/v1';
const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
const STALL_MS = 12_000;
const LOST_MS = 20_000;
let stallEndsAt = 0;
let answers = 0;
let lost = 0;
process.on('SIGUSR2', () => {
  stallEndsAt = Date.now() + STALL_MS;
  answers = 0;
  lost = 0;
  setTimeout(() => console.log(`stall over: ${lost} of ${answers} answers lost`), STALL_MS);
  console.log('stall: every third answer is lost');
});
const isLost = () => Date.now() < stallEndsAt && ++answers % 3 === 0 && ++lost > 0;
const travel = () => new Promise((resolve) => setTimeout(resolve, roundTrip / 2));

async function read(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function ask(req, body) {
  const headers = { ...req.headers, host: target.host, 'content-length': body.length };
  delete headers['transfer-encoding'];
  return new Promise((resolve, reject) => {
    const up = http.request(
      {
        host: target.hostname,
        port: target.port,
        method: req.method,
        path: req.url.slice(PREFIX.length) || '/',
        headers,
        agent,
      },
      (reply) => read(reply).then((data) => resolve({ reply, data }), reject)
    );
    up.on('error', reject);
    up.end(body);
  });
}

http
  .createServer({ keepAliveTimeout: 120_000 }, async (req, res) => {
    try {
      const body = await read(req);
      if (!req.url.startsWith(PREFIX)) {
        // Auth and storage are not part of this check.
        res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      await travel();
      const { reply, data } = await ask(req, body);
      await travel();
      if (isLost()) await new Promise((resolve) => setTimeout(resolve, LOST_MS));
      if (res.destroyed) return;
      res.writeHead(reply.statusCode, reply.headers).end(data);
    } catch (error) {
      if (!res.headersSent) res.writeHead(502);
      res.end(String(error));
    }
  })
  // Realtime is not part of this check either: the engine falls back to polling.
  .on('upgrade', (_req, socket) => socket.destroy())
  .listen(port, '0.0.0.0');
