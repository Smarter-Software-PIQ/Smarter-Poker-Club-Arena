/**
 * WHICH REQUESTS A PINNED BROWSER RUN ANSWERS WITH ITS OWN RELEASE (2026-12-30).
 *
 * The pure half of pinnedClientRelease.ts, which has the reason. It imports
 * nothing from Playwright so Vitest can load it.
 */
import { PRODUCTION_PUBLIC_HOST, PUBLIC_BASE_PATH, STATIC_ORIGIN } from './staticOriginPath';

const BASE = PUBLIC_BASE_PATH.slice(0, -1);

/** The arena document: every client route is answered with the one index.html. */
export function isArenaDocumentUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== PRODUCTION_PUBLIC_HOST)
    return false;
  if (url.pathname !== BASE && !url.pathname.startsWith(PUBLIC_BASE_PATH)) return false;
  const last = url.pathname.split('/').pop() || '';
  return last === 'index.html' || !/\.[a-z0-9]{2,5}$/i.test(last);
}

/** The release stamp, at either public address. */
export function isReleaseStampUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    ((url.hostname.toLowerCase() === PRODUCTION_PUBLIC_HOST &&
      url.pathname === `${PUBLIC_BASE_PATH}build-info.json`) ||
      (url.origin === STATIC_ORIGIN && url.pathname === '/build-info.json'))
  );
}

/** True for a page this app serves, never a gate, an error or a World Hub page. */
export function isArenaShell(html: string): boolean {
  return html.includes(`${PUBLIC_BASE_PATH}assets/`) && html.includes('id="root"');
}

/**
 * A document that lands somewhere else, answered in one step.
 *
 * The test runner never shows a route the second half of a redirect, so
 * passing one through would load an unpinned page (and hangs WebKit). The
 * saved document is served at the address asked for instead, and its first
 * script moves the address bar to where the redirect pointed, before the app
 * boots. As in a browser, the fragment survives unless the target names one.
 */
export function landingScript(target: string): string {
  const url = new URL(target);
  const to = JSON.stringify(url.pathname + url.search + url.hash).replace(/</g, '\\u003c');
  return `history.replaceState(history.state,'',${to}${url.hash ? '' : '+location.hash'});`;
}

export function withLandingScript(html: string, script: string): string {
  const at = /<head[^>]*>/i.exec(html);
  if (!at) throw new Error('The saved client document has no head.');
  const end = at.index + at[0].length;
  return `${html.slice(0, end)}<script>${script}</script>${html.slice(end)}`;
}

/** The page's own policy, plus this one script by its hash. Nothing is relaxed. */
export function allowScriptHash(policy: string, hash: string): string {
  return policy.replace(/(^|;\s*|,\s*)(script-src(?:-elem)?)(?=\s)/g, `$1$2 'sha256-${hash}'`);
}
