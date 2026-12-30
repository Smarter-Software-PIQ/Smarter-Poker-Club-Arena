/**
 * A PRODUCTION BROWSER RUN KEEPS THE RELEASE IT STARTED ON (2026-12-30).
 *
 * WHAT WAS HAPPENING. The browser suite takes about an hour and opened the
 * public address on every navigation. Publishes land every ten to twenty
 * minutes, so nearly every full run finished on a different release than it
 * began, and could certify neither. For three days a run could pass all 910
 * cases and still prove nothing. Holding publishes back until the browsers
 * finished (#14941) queued everybody else's work instead and was removed (#15124).
 *
 * WHAT THIS DOES. The workflow saves the document and the release stamp of the
 * release production serves when the run starts (scripts/ci/pinned-client-release.mjs)
 * and names that folder in CA_PINNED_CLIENT_RELEASE. Every arena document the
 * browsers open is then answered with that saved document. Its hashed scripts
 * and styles stay on the origin for good (the pool is append-only), so the page
 * keeps running the release under test while newer ones publish freely.
 *
 * WHAT STAYS REAL. The public address is still asked for every document: its
 * status, headers and final address reach the page, and an answer that is not the
 * arena page is passed through untouched. API calls, the engine and the
 * database are never answered here. Files without a hash in their name
 * (pictures, sounds) are read from the release now being served.
 *
 * IT CANNOT CERTIFY BY ACCIDENT. Every arena document a page receives is
 * recorded. One that did not come from the saved release writes `unpinned`,
 * and `pinned-client-release.mjs held` then refuses the certificate.
 *
 * WebKit does not show a service worker's requests to the test runner, so a
 * pinned WebKit context starts without one; Chromium keeps its worker.
 */
import {
  chromium,
  request as apiRequest,
  webkit,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type BrowserType,
  type Request,
  type Route,
} from '@playwright/test';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  allowScriptHash,
  isArenaDocumentUrl,
  isArenaShell,
  isReleaseStampUrl,
  landingScript,
  withLandingScript,
} from './pinnedClientPath';
import { targetsProduction } from './staticOriginPath';

const INSTALLED = Symbol.for('club-arena.e2e.pinned-client-release');
const READ_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
/** Headers that describe the bytes being replaced. */
const BODY_HEADERS = new Set(['content-length', 'content-encoding', 'etag', 'last-modified']);

type Pin = { dir: string; html: string; stamp: string };

function readPin(dir: string): Pin {
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  const stamp = readFileSync(join(dir, 'build-info.json'), 'utf8');
  if (!isArenaShell(html)) throw new Error('The saved client release holds no arena document.');
  if (!/^[0-9a-f]{40}$/.test(JSON.parse(stamp).ca_sha))
    throw new Error('The saved client release names no full SHA.');
  return { dir, html, stamp };
}

function record(pin: Pin, line: string): void {
  appendFileSync(join(pin.dir, 'documents.log'), `${line}\n`);
}

function stampResponse(pin: Pin, url: string): APIResponse {
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  const response = {
    ok: () => true,
    status: () => 200,
    statusText: () => 'OK',
    url: () => url,
    headers: () => headers,
    headersArray: () => Object.entries(headers).map(([name, value]) => ({ name, value })),
    body: async () => Buffer.from(pin.stamp),
    text: async () => pin.stamp,
    json: async () => JSON.parse(pin.stamp),
    dispose: async () => undefined,
  };
  return response as unknown as APIResponse;
}

function pinStampReads(context: APIRequestContext, pin: Pin, baseURL: string): void {
  const get = context.get.bind(context);
  context.get = async (url, options) => {
    const full = new URL(url, baseURL).href;
    return isReleaseStampUrl(full) ? stampResponse(pin, full) : get(url, options);
  };
}

async function pinContext(context: BrowserContext, pin: Pin, baseURL: string): Promise<void> {
  const answered = new WeakSet<Request>();
  pinStampReads(context.request, pin, baseURL);
  await context.route(
    (url) => isReleaseStampUrl(url.href),
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' },
        body: pin.stamp,
      })
  );
  await context.route(
    (url) => isArenaDocumentUrl(url.href),
    async (route: Route) => {
      const request = route.request();
      if (request.method() !== 'GET') return route.fallback();
      try {
        let url = request.url();
        let response = await route.fetch({ maxRedirects: 0, timeout: READ_TIMEOUT_MS });
        for (let hop = 0; hop < MAX_REDIRECTS; hop++) {
          const to = response.headers().location;
          if (response.status() < 300 || response.status() > 399 || !to) break;
          const next = new URL(to, url).href;
          if (!isArenaDocumentUrl(next)) break;
          url = next;
          response = await route.fetch({ url, maxRedirects: 0, timeout: READ_TIMEOUT_MS });
        }
        const type = response.headers()['content-type'] || '';
        const page = response.status() === 200 && type.includes('text/html');
        if (!page || !isArenaShell(await response.text())) {
          answered.add(request);
          return await route.fulfill({ response });
        }
        const headers = Object.fromEntries(
          Object.entries(response.headers()).filter(([name]) => !BODY_HEADERS.has(name))
        );
        let html = pin.html;
        if (url !== request.url()) {
          const script = landingScript(url);
          const hash = createHash('sha256').update(script).digest('base64');
          html = withLandingScript(html, script);
          for (const name of Object.keys(headers))
            if (name.startsWith('content-security-policy'))
              headers[name] = allowScriptHash(headers[name], hash);
        }
        answered.add(request);
        await route.fulfill({ status: 200, headers, body: html });
        record(pin, 'pinned');
      } catch {
        // A document that could not be read is a failed navigation, as it is
        // for a player. Never continue: that would load an unpinned release.
        answered.add(request);
        await route.abort('failed').catch(() => undefined);
      }
    }
  );
  context.on('response', (response) => {
    const request = response.request();
    if (request.resourceType() !== 'document' || response.status() !== 200) return;
    if (!isArenaDocumentUrl(response.url()) || response.fromServiceWorker()) return;
    if (!answered.has(request)) record(pin, `unpinned ${new URL(response.url()).pathname}`);
  });
}

function pinBrowserType(type: BrowserType, pin: Pin, baseURL: string): void {
  const launch = type.launch.bind(type);
  type.launch = async (...args: Parameters<BrowserType['launch']>) => {
    const browser: Browser = await launch(...args);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (options = {}) => {
      const context = await newContext(
        type.name() === 'webkit' ? { serviceWorkers: 'block', ...options } : options
      );
      await pinContext(context, pin, baseURL);
      return context;
    };
    return browser;
  };
}

/** Called once from playwright.config.ts. False when this run follows the public address. */
export function installPinnedClientRelease(baseURL: string): boolean {
  const dir = process.env.CA_PINNED_CLIENT_RELEASE;
  if (!dir || !targetsProduction(baseURL)) return false;
  const marked = chromium as typeof chromium & { [INSTALLED]?: true };
  if (marked[INSTALLED]) return true;
  marked[INSTALLED] = true;
  const pin = readPin(dir);
  pinBrowserType(chromium, pin, baseURL);
  pinBrowserType(webkit, pin, baseURL);
  const newContext = apiRequest.newContext.bind(apiRequest);
  apiRequest.newContext = async (options) => {
    const context = await newContext(options);
    pinStampReads(context, pin, options?.baseURL || baseURL);
    return context;
  };
  return true;
}
