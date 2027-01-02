import { arenaDisplayText } from './arenaDisplay/text';
/**
 * Route-level SEO for the Club Arena SPA.
 *
 * The World Hub (Next.js) renders its <head> on the server. Club Arena is a
 * Vite SPA served under smarter.poker/hub/club-arena, so its <head> ships once
 * from index.html and every route shares it. Until 2026-09-16 that shared head
 * said `noindex, nofollow`, which told Google to drop the entire arena.
 *
 * This module is the per-route answer. index.html now carries the indexable
 * defaults for the landing page; `applySeo` rewrites title, description,
 * canonical, robots and JSON-LD as the router moves, so:
 *
 *   - the public surfaces (landing, help centre, legal documents, and every
 *     tool page a signed-out visitor can read) are indexable with their own
 *     title, description, canonical and schema;
 *   - every private surface (wallet, tables, club dashboards, messages,
 *     admin) is `noindex` and carries no canonical, so a crawler that renders
 *     the app never files a player's private page.
 *
 * Googlebot renders JavaScript and honours robots meta set at render time as
 * long as the raw HTML does not already say noindex. Bing and the AI crawlers
 * mostly do not render; for them the static index.html head is the answer.
 *
 * Only DOM is touched here. No dependency, no context, no React import.
 */
import { WEB_APP_URL, WEB_ORIGIN } from './appBase';

export const DISCOVERABLE_APP_PATHS: readonly string[] = [
  '/features',
  '/play',
  '/tournaments',
  '/leaderboard',
  '/hand-history',
  '/stats',
  '/vip',
  '/rewards',
  '/cashier',
  '/search',
  '/clubs-list',
  '/community',
  '/smarter-hud',
  '/achievements',
  '/challenges',
  '/promotions',
  '/rakeback',
  '/bonuses',
  '/bankroll-challenge',
];

export function isDiscoverableAppPath(path: string): boolean {
  return DISCOVERABLE_APP_PATHS.includes(path);
}

export interface DiscoverSeoMeta {
  title: string;
  description: string;
  heading: string;
}

export const SITE_NAME = 'Smarter.Poker';
/**
 * The 1200x630 share card, drawn by the World Hub (/api/og/club-game) in the
 * same forged-chrome chassis as a shared table or tournament (2026-12-31).
 * Until then every arena page shared one static September picture. The words
 * are the World Hub's, chosen by `page`; an unknown page draws the home card.
 */
export const SHARE_CARD_URL = `${WEB_ORIGIN}/api/og/club-game`;
export const DEFAULT_OG_IMAGE = `${SHARE_CARD_URL}?page=home`;
export const ROBOTS_INDEX =
  'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
export const ROBOTS_NOINDEX = 'noindex, nofollow';

export type JsonLd = Record<string, unknown>;

export interface SeoEntry {
  /** Page <title>. `| Smarter.Poker` is appended unless already present. */
  title: string;
  description: string;
  /** In-app path the canonical URL is built from ('' or '/' is the landing). */
  canonicalPath: string;
  /** true = discoverable; false = noindex, nofollow, no canonical. */
  index: boolean;
  jsonLd?: JsonLd | JsonLd[];
  /** Public brand information only; never makes a signed-in route indexable. */
  brandedShare?: boolean;
  image?: string;
}

const ORGANIZATION: JsonLd = {
  '@type': 'Organization',
  '@id': `${WEB_ORIGIN}/#organization`,
  name: SITE_NAME,
  url: WEB_ORIGIN,
  logo: `${WEB_ORIGIN}/smarter-poker-logo.png`,
};

const POKER_ARENA_APP: JsonLd = {
  '@type': 'SoftwareApplication',
  '@id': `${WEB_APP_URL}#app`,
  name: 'Poker Arena',
  alternateName: ['Club Arena', 'Smarter.Poker Club Arena'],
  url: WEB_APP_URL,
  applicationCategory: 'GameApplication',
  applicationSubCategory: 'Poker',
  operatingSystem: 'Web, iOS, Android',
  isAccessibleForFree: true,
  inLanguage: 'en',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  publisher: { '@id': `${WEB_ORIGIN}/#organization` },
  description:
    'Private Online Poker Clubs On Smarter.Poker With Real Time Cash Games And Tournaments, Hand Histories, Player Statistics, Leaderboards, Unions And Full Club Management.',
  featureList: [
    'Private Poker Clubs',
    'Real Time Cash Games',
    'Multi Table Tournaments',
    'Hand Histories And Replays',
    'Player Statistics And Leaderboards',
    'Club Cashier And Chip Management',
    'Unions And Cross Club Games',
    'Diamond Arena Membership (Funded Games Not Yet Open)',
  ],
};

function breadcrumbs(items: Array<{ name: string; path: string }>): JsonLd {
  return {
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: SITE_NAME, item: WEB_ORIGIN },
      ...items.map((item, i) => ({
        '@type': 'ListItem',
        position: i + 2,
        name: item.name,
        item: canonicalUrl(item.path),
      })),
    ],
  };
}

const ARENA_CRUMB = { name: 'Poker Arena', path: '/' };

/**
 * Google's FAQPage rich result for the Help Center, built from the same
 * FAQ_ITEMS the page (and its prerender) renders, so the schema can never
 * say something the page does not. Answers are plain text already.
 */
function helpFaqPage(faqs: Array<{ question: string; answer: string }>): JsonLd {
  return faqPage('/help', faqs);
}

/** Help FAQ schema loads with the Help Center, not with first paint. */
export function registerHelpFaq(faqs: Array<{ question: string; answer: string }>): void {
  const help = PUBLIC_ROUTES['/help'];
  if (!help) return;
  const graph = Array.isArray(help.jsonLd) ? help.jsonLd : help.jsonLd ? [help.jsonLd] : [];
  if (graph.some((node) => (node as { '@type'?: string })['@type'] === 'FAQPage')) return;
  help.jsonLd = [...graph, helpFaqPage(faqs)];
}

export function faqPage(path: string, faqs: Array<{ question: string; answer: string }>): JsonLd {
  return {
    '@type': 'FAQPage',
    '@id': `${canonicalUrl(path)}#faq`,
    mainEntity: faqs.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
}

/** Attach FAQPage schema after the discover catalog loads, without putting that catalog in first paint. */
export function attachDiscoverFaq(
  seo: SeoEntry,
  faqs: Array<{ question: string; answer: string }>
): SeoEntry {
  const graph = Array.isArray(seo.jsonLd) ? [...seo.jsonLd] : seo.jsonLd ? [seo.jsonLd] : [];
  if (graph.some((node) => (node as { '@type'?: string })['@type'] === 'FAQPage')) return seo;
  const path = seo.canonicalPath || '/';
  return { ...seo, jsonLd: [...graph, faqPage(path, faqs)] };
}

/*
 * AEO phase 3 (2026-09-18): these five titles were the bare document name,
 * so with " | Smarter.Poker" appended they read exactly like the World Hub's
 * own pages. /hub/club-arena/legal/tos and /terms both shipped
 * "Terms Of Service | Smarter.Poker", and both are indexed, on one domain,
 * for two different documents. /legal/privacy and /privacy were the same,
 * and /help sat a word away from /hub/help.
 *
 * Each now names the product whose document it is. The descriptions already
 * said "Poker Arena"; only the titles did not. All five render inside the
 * 60 characters a result shows, brand suffix counted.
 */
/** Public, indexable routes. Everything not listed here is noindex. */
const PUBLIC_ROUTES: Record<string, Omit<SeoEntry, 'index'>> = {
  '/': {
    title: 'Poker Arena | Private Online Poker Clubs',
    description:
      'Create Or Join A Private Online Poker Club On Smarter.Poker. Real Time Cash Games, Tournaments, Hand Histories, Player Stats, Leaderboards, Unions And Full Club Management.',
    canonicalPath: '/',
    jsonLd: [ORGANIZATION, POKER_ARENA_APP, breadcrumbs([ARENA_CRUMB])],
  },
  '/help': {
    title: 'Poker Arena Help Center',
    description:
      'Answers To The Most Common Poker Arena Questions: Accounts, Joining And Running Clubs, Cash Games And Tournaments, Rewards, Fair Gaming And Player Safety.',
    canonicalPath: '/help',
    image: `${SHARE_CARD_URL}?page=help`,
    jsonLd: [breadcrumbs([ARENA_CRUMB, { name: 'Help Center', path: '/help' }])],
  },
  '/legal': {
    title: 'Poker Arena Legal Center',
    description:
      'The Poker Arena Legal Center: Terms Of Service, Privacy Policy, Fair Gaming Standards And Club Promotion Rules For Smarter.Poker Private Poker Clubs.',
    canonicalPath: '/legal',
    image: `${SHARE_CARD_URL}?page=legal`,
    jsonLd: breadcrumbs([ARENA_CRUMB, { name: 'Legal Center', path: '/legal' }]),
  },
  '/legal/tos': {
    title: 'Poker Arena Terms Of Service',
    description:
      'The Terms Of Service For Playing In And Operating Private Poker Clubs On Poker Arena At Smarter.Poker.',
    canonicalPath: '/legal/tos',
    image: `${SHARE_CARD_URL}?page=tos`,
    jsonLd: breadcrumbs([
      ARENA_CRUMB,
      { name: 'Legal Center', path: '/legal' },
      { name: 'Terms Of Service', path: '/legal/tos' },
    ]),
  },
  '/legal/privacy': {
    title: 'Poker Arena Privacy Policy',
    description:
      'How Poker Arena Collects, Uses And Protects Player Information Across Smarter.Poker Private Poker Clubs.',
    canonicalPath: '/legal/privacy',
    image: `${SHARE_CARD_URL}?page=privacy`,
    jsonLd: breadcrumbs([
      ARENA_CRUMB,
      { name: 'Legal Center', path: '/legal' },
      { name: 'Privacy Policy', path: '/legal/privacy' },
    ]),
  },
  '/legal/fair-gaming': {
    title: 'Poker Arena Fair Gaming Policy',
    description:
      'The Fair Gaming Standards Behind Every Poker Arena Table: Server Side Shuffling, Collusion Detection, Anti Cheat Monitoring And Dispute Resolution.',
    canonicalPath: '/legal/fair-gaming',
    image: `${SHARE_CARD_URL}?page=fair-gaming`,
    jsonLd: breadcrumbs([
      ARENA_CRUMB,
      { name: 'Legal Center', path: '/legal' },
      { name: 'Fair Gaming Policy', path: '/legal/fair-gaming' },
    ]),
  },
  '/legal/promo-chips': {
    title: 'Poker Arena Promo Chip Rules',
    description:
      'See How Promo Chips Work In Poker Arena: Play Right Away, Then Pay Fees To Cash Out Your Winnings And Your Free Chips.',
    canonicalPath: '/legal/promo-chips',
    // The two fee multiples on the card. The indexable law test holds them to the published rules.
    image: `${SHARE_CARD_URL}?page=promo-chips&fees=4&wins=2`,
    jsonLd: breadcrumbs([
      ARENA_CRUMB,
      { name: 'Legal Center', path: '/legal' },
      { name: 'Promotion Rules', path: '/legal/promotions' },
      { name: 'Promo Chip Rules', path: '/legal/promo-chips' },
    ]),
  },
  '/legal/promotions': {
    title: 'Poker Arena Promotion Rules',
    description:
      'The Rules That Govern Club Promotions, Bonuses And Jackpots Inside Poker Arena Private Poker Clubs On Smarter.Poker.',
    canonicalPath: '/legal/promotions',
    image: `${SHARE_CARD_URL}?page=promotions`,
    jsonLd: breadcrumbs([
      ARENA_CRUMB,
      { name: 'Legal Center', path: '/legal' },
      { name: 'Promotion Rules', path: '/legal/promotions' },
    ]),
  },
};

/** Fill unique titles after the slim meta table loads. First paint keeps only the path list. */
export function registerDiscoverSeo(meta: Record<string, DiscoverSeoMeta>): void {
  for (const path of DISCOVERABLE_APP_PATHS) {
    const page = meta[path];
    if (!page) continue;
    PUBLIC_ROUTES[path] = {
      title: page.title,
      description: page.description,
      canonicalPath: path,
      // World Hub's 'promotions' card is the legal rules page, so the offers page has its own key.
      image: `${SHARE_CARD_URL}?page=${path === '/promotions' ? 'club-promotions' : path.slice(1)}`,
      jsonLd: [
        ORGANIZATION,
        POKER_ARENA_APP,
        breadcrumbs([ARENA_CRUMB, { name: page.heading, path }]),
      ],
    };
  }
}

const PRIVATE_DEFAULT: SeoEntry = {
  title: 'Poker Arena',
  description: PUBLIC_ROUTES['/'].description,
  canonicalPath: '',
  index: false,
};

/** In-app paths the sitemap and the landing page link to. */
export const PUBLIC_PATHS: readonly string[] = [
  ...Object.keys(PUBLIC_ROUTES),
  ...DISCOVERABLE_APP_PATHS,
];

/** Canonical absolute URL for an in-app path, with no trailing slash. */
export function canonicalUrl(inAppPath: string): string {
  const trimmed = inAppPath.replace(/^\/+|\/+$/g, '');
  return trimmed ? `${WEB_APP_URL}/${trimmed}` : WEB_APP_URL;
}

/** Normalise a router pathname to a lookup key: no trailing slash, '/' root. */
export function normalisePath(pathname: string): string {
  const stripped = pathname.replace(/\/+$/g, '');
  return stripped === '' ? '/' : stripped;
}

export const KINGS_CLUB_IMAGE = `${WEB_APP_URL}/images/kings-club-logo.png`;
export const KINGS_PREVIEW_PATHS = ['/clubs/kings-club', '/invite/kings-club'] as const;
const KINGS_IDENTIFIERS = new Set([
  'kings-club',
  'shark-club',
  '25450',
  'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
]);

/** Only the already-public identity is shared; no membership, wallet or game data. */
function kingsSeo(invite: boolean, identityPage: boolean): SeoEntry {
  const clubUrl = canonicalUrl('/clubs/kings-club');
  const pagePath = invite ? '/invite/kings-club' : '/clubs/kings-club';
  const organization: JsonLd = {
    '@type': 'Organization',
    '@id': `${clubUrl}#club`,
    name: 'KINGS CLUB',
    url: clubUrl,
    image: KINGS_CLUB_IMAGE,
    logo: {
      '@type': 'ImageObject',
      '@id': `${clubUrl}#logo`,
      url: KINGS_CLUB_IMAGE,
      width: 1254,
      height: 1254,
    },
    sameAs: `${WEB_ORIGIN}/hub/social-pages/eba7d82a-94dd-43b8-840d-1d547961174a`,
  };
  return {
    title: invite ? 'Join KINGS CLUB' : 'KINGS CLUB',
    description:
      'KINGS CLUB On Smarter.Poker. Club ID 25450. Open The Club Or Use Your Invitation To Join The Existing Poker Community.',
    canonicalPath: pagePath,
    index: false,
    brandedShare: true,
    image: KINGS_CLUB_IMAGE,
    jsonLd: identityPage
      ? [
          organization,
          {
            '@type': 'WebPage',
            '@id': `${canonicalUrl(pagePath)}#webpage`,
            name: invite ? 'Join KINGS CLUB' : 'KINGS CLUB',
            url: canonicalUrl(pagePath),
            about: { '@id': `${clubUrl}#club` },
            primaryImageOfPage: { '@id': `${clubUrl}#logo` },
          },
        ]
      : undefined,
  };
}

export function resolveSeo(pathname: string, search = ''): SeoEntry {
  const path = normalisePath(pathname);
  const club = /^\/(clubs|invite)\/([^/]+)(.*)$/i.exec(path);
  if (club && KINGS_IDENTIFIERS.has(club[2].toLowerCase())) {
    return kingsSeo(club[1].toLowerCase() === 'invite', !club[3]);
  }
  const query = new URLSearchParams(search);
  const identifier = query.get('club') || query.get('clubId') || query.get('club_id');
  if (
    ['/stats', '/marketplace'].includes(path) &&
    identifier &&
    KINGS_IDENTIFIERS.has(identifier.toLowerCase())
  )
    return kingsSeo(false, false);
  const entry = PUBLIC_ROUTES[path];
  if (entry) return { ...entry, index: true };
  if (isDiscoverableAppPath(path)) {
    return {
      title: 'Poker Arena',
      description: PUBLIC_ROUTES['/'].description,
      canonicalPath: path,
      index: true,
      jsonLd: [
        ORGANIZATION,
        POKER_ARENA_APP,
        breadcrumbs([ARENA_CRUMB, { name: 'Poker Arena', path }]),
      ],
    };
  }
  return PRIVATE_DEFAULT;
}

// ─── DOM ────────────────────────────────────────────────────────────────────

const JSON_LD_ID = 'route-jsonld';

function upsertMeta(selector: string, attrs: Record<string, string>, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(selector);
  if (!el) {
    el = document.createElement('meta');
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function setCanonical(href: string | null) {
  let link = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!href) {
    link?.remove();
    return;
  }
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

function setJsonLd(jsonLd: SeoEntry['jsonLd']) {
  let script = document.getElementById(JSON_LD_ID) as HTMLScriptElement | null;
  if (!jsonLd) {
    script?.remove();
    return;
  }
  if (!script) {
    script = document.createElement('script');
    script.id = JSON_LD_ID;
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  const graph = Array.isArray(jsonLd) ? jsonLd : [jsonLd];
  script.textContent = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph });
}

export function fullTitle(title: string): string {
  const display = arenaDisplayText(title);
  return display.includes(SITE_NAME) ? display : `${display} | ${SITE_NAME}`;
}

/**
 * Write one route's SEO into <head>. Idempotent: the same tags are reused on
 * every call, and a private route leaves the page title alone so the pages
 * that already set `document.title` for themselves keep doing so.
 */
export function applySeo(entry: SeoEntry): void {
  if (typeof document === 'undefined') return;

  const canonical = entry.index ? canonicalUrl(entry.canonicalPath) : null;
  const ogTitle = fullTitle(entry.title);

  if (entry.index || entry.brandedShare) {
    document.title = ogTitle;
  }
  upsertMeta('meta[name="description"]', { name: 'description' }, entry.description);
  upsertMeta('meta[property="og:title"]', { property: 'og:title' }, ogTitle);
  upsertMeta('meta[property="og:description"]', { property: 'og:description' }, entry.description);
  upsertMeta('meta[name="twitter:title"]', { name: 'twitter:title' }, ogTitle);
  upsertMeta(
    'meta[name="twitter:description"]',
    { name: 'twitter:description' },
    entry.description
  );
  upsertMeta('meta[property="og:url"]', { property: 'og:url' }, canonicalUrl(entry.canonicalPath));
  const image = entry.image || DEFAULT_OG_IMAGE;
  upsertMeta('meta[property="og:image"]', { property: 'og:image' }, image);
  upsertMeta('meta[property="og:image:secure_url"]', { property: 'og:image:secure_url' }, image);
  upsertMeta('meta[name="twitter:image"]', { name: 'twitter:image' }, image);
  upsertMeta(
    'meta[name="twitter:card"]',
    { name: 'twitter:card' },
    entry.brandedShare ? 'summary' : 'summary_large_image'
  );
  for (const [key, value] of Object.entries({
    width: entry.brandedShare ? '1254' : '1200',
    height: entry.brandedShare ? '1254' : '630',
    type: 'image/png',
    alt: entry.brandedShare ? 'KINGS CLUB Logo' : 'Poker Arena On Smarter.Poker',
  })) {
    upsertMeta(`meta[property="og:image:${key}"]`, { property: `og:image:${key}` }, value);
  }
  upsertMeta(
    'meta[name="twitter:image:alt"]',
    { name: 'twitter:image:alt' },
    entry.brandedShare ? 'KINGS CLUB Logo' : 'Poker Arena On Smarter.Poker'
  );

  upsertMeta(
    'meta[name="robots"]',
    { name: 'robots' },
    entry.index ? ROBOTS_INDEX : ROBOTS_NOINDEX
  );
  setCanonical(canonical);
  setJsonLd(entry.index || entry.brandedShare ? entry.jsonLd : undefined);
}
