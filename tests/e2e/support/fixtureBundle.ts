import { build, type Plugin } from 'esbuild';
import { basename } from 'node:path';

/**
 * Browser fixtures that mount real lobby components.
 *
 * The lobby imports every tournament illustration (274 WebP files, about
 * 9.6 MB). Until 2026-12-17 these fixtures inlined each picture as a data
 * URL, so every test pushed a 12.8 to 13.9 MB script through the browser
 * protocol (one case pushed it four times) for a page that paints a handful
 * of pictures, and rebuilt it per test. WebKit on a busy runner spent most
 * of a 30 second test parsing that string, so the tournament title cases
 * timed out on pull requests that never touched the lobby.
 *
 * Pictures now load as ordinary files from FIXTURE_ARTWORK_ORIGIN, served
 * by serveFixtureArtwork from the build's own output, so a page receives
 * only the script and the pictures it actually paints. Each fixture builds
 * once per worker.
 */
export const FIXTURE_ARTWORK_ORIGIN = 'https://fixture-art.invalid';

/** A fixture script this size or larger means pictures were inlined again. */
export const FIXTURE_SCRIPT_BUDGET_BYTES = 4_500_000;

export interface FixtureBundle {
  script: string;
  assets: ReadonlyMap<string, Uint8Array>;
  /** Source files the bundle read, for fixtures that load their own CSS. */
  inputs: readonly string[];
}

export interface FixtureBundleOptions {
  entry: string;
  env: Record<string, unknown>;
  plugins?: Plugin[];
}

const cache = new Map<string, Promise<FixtureBundle>>();

export function fixtureBundle(options: FixtureBundleOptions): Promise<FixtureBundle> {
  const key = JSON.stringify([options.entry, options.env]);
  let pending = cache.get(key);
  if (!pending) {
    pending = buildFixtureBundle(options);
    cache.set(key, pending);
  }
  return pending;
}

async function buildFixtureBundle({
  entry,
  env,
  plugins = [],
}: FixtureBundleOptions): Promise<FixtureBundle> {
  const result = await build({
    entryPoints: [entry],
    jsx: 'automatic',
    bundle: true,
    write: false,
    metafile: true,
    outdir: 'browser-fixture',
    entryNames: 'fixture',
    assetNames: '[name]-[hash]',
    publicPath: FIXTURE_ARTWORK_ORIGIN,
    format: 'iife',
    platform: 'browser',
    logLevel: 'silent',
    loader: {
      '.css': 'empty',
      '.webp': 'file',
      '.png': 'file',
      '.svg': 'file',
      '.jpg': 'file',
    },
    define: {
      'import.meta.env': JSON.stringify(env),
      'process.env.NODE_ENV': '"test"',
    },
    plugins,
  });
  const script = result.outputFiles.find((file) => basename(file.path) === 'fixture.js');
  if (!script) throw new Error(`The ${entry} fixture build produced no script`);
  const assets = new Map<string, Uint8Array>();
  for (const file of result.outputFiles) {
    if (file !== script) assets.set(basename(file.path), file.contents);
  }
  return { script: script.text, assets, inputs: Object.keys(result.metafile.inputs) };
}

const contentTypes: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  svg: 'image/svg+xml',
  jpg: 'image/jpeg',
};

interface ArtworkRoute {
  request(): { url(): string };
  fulfill(response: { status: number; contentType?: string; body?: Buffer }): Promise<void>;
}

/**
 * Serve a fixture's pictures from its own build; an unknown name is a 404.
 * Register it after any catch-all route: Playwright asks the newest first.
 */
export async function serveFixtureArtwork(
  page: { route(url: string, handler: (route: ArtworkRoute) => Promise<void>): Promise<unknown> },
  bundle: FixtureBundle
): Promise<void> {
  await page.route(`${FIXTURE_ARTWORK_ORIGIN}/**`, (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.slice(1));
    const body = bundle.assets.get(name);
    if (!body) return route.fulfill({ status: 404 });
    return route.fulfill({
      status: 200,
      contentType: contentTypes[name.split('.').pop() ?? ''] ?? 'application/octet-stream',
      body: Buffer.from(body),
    });
  });
}

/** The compact lobby rows fixture, with the app's network and preloads stubbed. */
export function lobbyRowsBundle(): Promise<FixtureBundle> {
  return fixtureBundle({
    entry: 'tests/e2e/support/compactLobbyRowsFixture.tsx',
    env: {
      VITE_SUPABASE_URL: 'https://fixture.invalid',
      VITE_SUPABASE_ANON_KEY: 'local-fixture',
      DEV: true,
      BASE_URL: '/',
    },
    plugins: [
      {
        name: 'no-fixture-transport',
        setup(fixture) {
          fixture.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }));
          fixture.onResolve({ filter: /\/tableWarmup$/ }, () => ({
            path: 'warmup',
            namespace: 'fixture',
          }));
          fixture.onResolve({ filter: /\/ChunkPreloader$/ }, () => ({
            path: 'prefetch',
            namespace: 'fixture',
          }));
          fixture.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({
            contents:
              args.path === 'prefetch'
                ? 'export const prefetchIntent=()=>({});'
                : 'export const warmTable=()=>{}; export const observeLobbyTableWarmups=()=>()=>{};',
          }));
        },
      },
    ],
  });
}

/** The game lobby card fixture, mounted under the real /hub/club-arena/ base. */
export function gameLobbyCardBundle(): Promise<FixtureBundle> {
  return fixtureBundle({
    entry: 'tests/e2e/support/gameLobbyCardFixture.tsx',
    env: {
      VITE_SUPABASE_URL: 'https://fixture.invalid',
      VITE_SUPABASE_ANON_KEY: 'local-fixture',
      VITE_MEDIA_BASE: 'https://fixture.invalid/hub/club-arena/',
      BASE_URL: '/hub/club-arena/',
      DEV: true,
    },
  });
}

/** The Must Move / Game Lobby roster fixture: the real modal and its real read. */
export function mustMoveLobbyBundle(): Promise<FixtureBundle> {
  return fixtureBundle({
    entry: 'tests/e2e/support/mustMoveLobbyRosterFixture.tsx',
    env: {
      VITE_SUPABASE_URL: 'https://fixture.invalid',
      VITE_SUPABASE_ANON_KEY: 'local-fixture',
      DEV: true,
      BASE_URL: '/',
    },
  });
}
