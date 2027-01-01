// Test preload only (node --import): replaces global fetch with a closed,
// recorded model of GitHub, so the REAL trusted money trigger scripts run
// unchanged on either route (pull request, merge group). The model is the JSON
// in STUB_MODEL; every request is appended to STUB_LOG; anything the model does
// not hold answers 500, and a write the model does not expect answers 500 too.
//   pull        the pull request object (GET pulls/<n>)
//   pullFiles   pages of GET pulls/<n>/files
//   compares    { "<a>...<b>": compare answer }   (matched without the query)
//   trees       { "<commit>": listing of supabase/migrations at that commit }
//   files       { "<commit>": { "<path>": sql text } }  (GET contents/<path>?ref=<commit>)
//   lie         { "<path>": sql text } contents answered for the path instead of the tree's bytes
//   queue       merge queue entries (POST graphql)
//   ruleset     GET rulesets/21163380
//   fail        [ "<substring of a url>" ]  requests answered 500
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const model = JSON.parse(fs.readFileSync(process.env.STUB_MODEL, 'utf8'));
const log = process.env.STUB_LOG;
const appId = process.env.REPORTER_APP_ID;
const blob = (sql) => {
  const bytes = Buffer.from(sql, 'utf8');
  return { sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), bytes };
};
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
globalThis.fetch = async (url, init = {}) => {
  const method = init.method || 'GET';
  const target = String(url);
  fs.appendFileSync(log, JSON.stringify({ method, url: target, accept: init.headers?.Accept ?? null }) + '\n');
  if ((model.fail ?? []).some((part) => target.includes(part))) return json({}, 500);
  if (method === 'DELETE' && target.endsWith('/installation/token')) return { ok: true, status: 204, json: async () => ({}) };
  if (method === 'POST' && target === 'https://api.github.com/graphql') {
    return json({ data: { repository: { mergeQueue: model.queue === null ? null : { entries: { nodes: model.queue ?? [] } } } } });
  }
  const route = /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/(.*)$/.exec(target)?.[1];
  if (route === undefined) return json({}, 500);
  if (method === 'POST' && route === 'check-runs') {
    const body = JSON.parse(init.body);
    return json({ id: 77, head_sha: body.head_sha, app: { id: Number(appId) } });
  }
  if (method === 'PATCH' && route === 'check-runs/77') {
    const body = JSON.parse(init.body);
    fs.appendFileSync(log, JSON.stringify({ reported: body.conclusion }) + '\n');
    return json({ id: 77, head_sha: model.checkHead, app: { id: Number(appId) }, conclusion: body.conclusion });
  }
  if (method !== 'GET') return json({}, 500);
  if (route === 'rulesets/21163380' && model.ruleset) return json(model.ruleset);
  if (/^pulls\/\d+$/.test(route) && model.pull) return json(model.pull);
  const page = /^pulls\/\d+\/files\?per_page=100&page=(\d+)$/.exec(route);
  if (page && model.pullFiles) return json(model.pullFiles[Number(page[1]) - 1] ?? []);
  const compare = /^compare\/([^?]+)(?:\?.*)?$/.exec(route);
  if (compare && model.compares?.[compare[1]]) return json(model.compares[compare[1]]);
  const tree = /^git\/trees\/([0-9a-f]{40}):supabase\/migrations$/.exec(route);
  if (tree && model.trees?.[tree[1]]) return json(model.trees[tree[1]]);
  const content = /^contents\/(.+)\?ref=([0-9a-f]{40})$/.exec(route);
  if (content) {
    const path = content[1].split('/').map(decodeURIComponent).join('/');
    const sql = model.lie?.[path] ?? model.files?.[content[2]]?.[path];
    if (typeof sql === 'string') {
      const { sha, bytes } = blob(sql);
      return json({ type: 'file', path, sha, size: bytes.length, encoding: 'base64', content: bytes.toString('base64') });
    }
  }
  return json({}, 500);
};
