/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  DEEP LINKS — a URL opened the app; route it (native only)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Two shapes reach the app:
 *
 *   clubarena://clubs/abc?x=1                  the custom scheme (works with
 *                                              no store account; registered
 *                                              in Info.plist / AndroidManifest)
 *   https://smarter.poker/hub/club-arena/...   a universal / app link (needs
 *                                              apple-app-site-association and
 *                                              assetlinks.json on smarter.poker,
 *                                              which need Dan's Team ID and
 *                                              signing certificate - phase 6)
 *
 * Both reduce to an in-app path and go through the router bridge, so the app
 * routes in place: no reload, every open table kept.
 *
 * Auth links are the special case. Supabase sends password-reset and email
 * confirmation links to `redirectTo`; when that lands here the tokens are in
 * the URL and no page load happened, so detectSessionInUrl never saw them.
 * They are handed to the SDK explicitly:
 *   #access_token=..&refresh_token=..[&type=recovery]   -> setSession()
 *   ?code=..                                            -> exchangeCodeForSession()
 * and a recovery link then opens the "set a new password" form.
 *
 * ONLY A VERIFIED https://smarter.poker LINK MAY CARRY A SESSION (2026-12-10).
 * Every auth email the app sends points at https://smarter.poker/hub/club-arena
 * (src/lib/authReturnUrl.ts), never at clubarena://. Any other app, page or QR
 * code can open clubarena://...#access_token=..&refresh_token=.. though, and
 * handing those tokens to setSession() signed the player into whatever account
 * the link carried (login CSRF / session fixation: deposits, buy-ins and chat
 * then land in the attacker's account). So credentials are honoured only when
 * the link is https on smarter.poker, the host the OS verifies against
 * apple-app-site-association / assetlinks.json. From any other shape they are
 * dropped and the player lands on the path with nothing signed in or out.
 */

import { appNavigate } from '../routerBridge';
import { toInAppPath } from '../signIn';

const WEB_PREFIX = '/hub/club-arena';
const SCHEME = 'clubarena';

export interface ParsedAppUrl {
  /** In-app path plus search, e.g. '/clubs/abc?x=1'. */
  path: string;
  hashParams: URLSearchParams;
  searchParams: URLSearchParams;
  /**
   * True only for https://smarter.poker (or www) links: the one shape an auth
   * email can legitimately arrive in. Tokens or a code on any other shape
   * (custom scheme, http, the webview origin) are never handed to the SDK.
   */
  authTrusted: boolean;
}

function mapShareShortPath(pathname: string): string | null {
  const clean = pathname.replace(/\/+$/, '');
  const gMatch = /^\/g\/([^/?#]+)$/.exec(clean);
  if (gMatch) return `/table/${gMatch[1]}`;
  const lMatch = /^\/l\/([^/?#]+)$/.exec(clean);
  if (lMatch) return `/lightning/${lMatch[1]}`;
  const tMatch = /^\/t\/([^/?#]+)$/.exec(clean);
  if (tMatch) return `/tournaments/${tMatch[1]}`;
  return null;
}

/** Pure: turn either URL shape into an in-app path. null = not ours. */
export function parseAppUrl(raw: string): ParsedAppUrl | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''));
  const searchParams = url.searchParams;

  if (url.protocol === `${SCHEME}:`) {
    // clubarena://clubs/abc -> host 'clubs', pathname '/abc'
    const joined = `/${url.host}${url.pathname}`.replace(/\/+$/, '') || '/';
    const mapped = mapShareShortPath(joined) ?? joined;
    return {
      path: `${mapped === '' ? '/' : mapped}${url.search}`,
      hashParams,
      searchParams,
      authTrusted: false,
    };
  }
  if (url.protocol === 'https:' || url.protocol === 'http:') {
    const p = url.pathname;
    const ours = url.hostname === 'smarter.poker' || url.hostname === 'www.smarter.poker';
    const authTrusted = ours && url.protocol === 'https:';
    if (ours && (p === WEB_PREFIX || p.startsWith(WEB_PREFIX + '/'))) {
      return { path: `${toInAppPath(p)}${url.search}`, hashParams, searchParams, authTrusted };
    }
    // A Share & Invite short link (smarter.poker/i/<CODE>, 2026-10-15) opens
    // the in-app /i/:code route, which resolves it to the club's join page.
    if (ours && /^\/i\/[A-Za-z0-9]{7}\/?$/.test(p)) {
      return {
        path: `${p.replace(/\/$/, '')}${url.search}`,
        hashParams,
        searchParams,
        authTrusted,
      };
    }
    // Shared table (/g/:id), Lightning (/l/:id), and tournament (/t/:id)
    // preview links resolve straight to their in-app destinations on native.
    if (ours) {
      const mapped = mapShareShortPath(p);
      if (mapped) {
        return { path: `${mapped}${url.search}`, hashParams, searchParams, authTrusted };
      }
    }
    // capacitor://localhost and https://localhost are the webview itself.
    if (url.hostname === 'localhost') {
      return { path: `${p}${url.search}`, hashParams, searchParams, authTrusted: false };
    }
    return null;
  }
  if (url.protocol === 'capacitor:') {
    return {
      path: `${url.pathname}${url.search}`,
      hashParams,
      searchParams,
      authTrusted: false,
    };
  }
  return null;
}

let lastHandled = '';

/** Entry point for App.addListener('appUrlOpen') and App.getLaunchUrl(). */
export async function handleAppUrl(raw: string | null | undefined): Promise<void> {
  if (!raw || raw === lastHandled) return;
  lastHandled = raw;
  const parsed = parseAppUrl(raw);
  if (!parsed) return;
  const { hashParams, searchParams, authTrusted } = parsed;
  let { path } = parsed;

  const carriesCredentials =
    hashParams.has('access_token') || hashParams.has('refresh_token') || searchParams.has('code');
  if (carriesCredentials && !authTrusted) {
    // Never sign a player into an account a foreign link chose. Drop the
    // credentials (and the code from the path) and route as a plain link.
    const kept = new URLSearchParams(searchParams);
    kept.delete('code');
    const q = kept.toString();
    path = `${path.split('?')[0]}${q ? `?${q}` : ''}`;
    appNavigate(stripAuthRoute(path));
    return;
  }

  const accessToken = hashParams.get('access_token');
  const refreshToken = hashParams.get('refresh_token');
  const code = searchParams.get('code');
  const errorDescription =
    hashParams.get('error_description') || searchParams.get('error_description');

  if (errorDescription) {
    appNavigate(`/auth?authError=${encodeURIComponent(errorDescription)}`, { replace: true });
    return;
  }

  if ((accessToken && refreshToken) || code) {
    const { supabase } = await import('../supabase');
    try {
      if (accessToken && refreshToken) {
        await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
      } else if (code) {
        await supabase.auth.exchangeCodeForSession(code);
      }
    } catch {
      appNavigate('/auth?authError=link_expired', { replace: true });
      return;
    }
    const isRecovery =
      hashParams.get('type') === 'recovery' || searchParams.get('mode') === 'update';
    if (isRecovery) {
      appNavigate('/auth?mode=update', { replace: true });
      return;
    }
    appNavigate(stripAuthRoute(path), { replace: true });
    return;
  }

  appNavigate(path);
}

function stripAuthRoute(path: string): string {
  return path === '/auth' || path.startsWith('/auth?') ? '/' : path;
}
