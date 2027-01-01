/**
 * Bundles the money popup fixture (scripts and stylesheets) for
 * tests/e2e/css/moneyPopupCases.ts. Pictures are never inlined: the case serves
 * them from public/, late, the way a first visit gets them. Two modules are
 * swapped for offline stand-ins: src/lib/supabase.ts and src/hooks/useAuthUser.ts.
 */
import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../..');

const swaps = [
  [/[\\/]src[\\/]lib[\\/]supabase(\.ts)?$/, resolve(HERE, 'supabaseStub.ts')],
  [/[\\/]src[\\/]hooks[\\/]useAuthUser(\.ts)?$/, resolve(HERE, 'authStub.ts')],
];

const offline = {
  name: 'money-popups-offline',
  setup(b) {
    b.onResolve({ filter: /(supabase|useAuthUser)$/ }, (args) => {
      if (args.importer.startsWith(HERE)) return undefined;
      const full = args.path.startsWith('@/')
        ? resolve(ROOT, 'src', args.path.slice(2))
        : resolve(args.resolveDir, args.path);
      const swap = swaps.find(([re]) => re.test(full));
      return swap ? { path: swap[1] } : undefined;
    });
  },
};

const NO_ART = ['.png', '.webp', '.svg', '.jpg', '.mp3', '.wav', '.woff2'];
let built;

/** Built once per worker. */
export function buildMoneyPopups() {
  built ??= build({
    entryPoints: [resolve(HERE, 'moneyPopupsFixture.tsx')],
    absWorkingDir: ROOT,
    bundle: true,
    write: false,
    jsx: 'automatic',
    format: 'iife',
    platform: 'browser',
    outdir: 'money-popups',
    logLevel: 'silent',
    alias: { '@': resolve(ROOT, 'src') },
    external: ['/rewards/*', '/assets/*', '/hub/*', '/fonts/*', '/images/*'],
    plugins: [offline],
    loader: Object.fromEntries(NO_ART.map((ext) => [ext, 'empty'])),
    // Vite's import.meta.glob has no esbuild meaning; an empty catalogue serves.
    banner: { js: 'var __moneyPopupsGlob = function () { return {}; };' },
    define: {
      'import.meta.glob': '__moneyPopupsGlob',
      'import.meta.env': JSON.stringify({
        VITE_SUPABASE_URL: 'https://offline.fixture',
        VITE_SUPABASE_ANON_KEY: 'fixture',
        BASE_URL: '/hub/club-arena/',
        DEV: false,
        PROD: true,
        MODE: 'test',
      }),
      'process.env.NODE_ENV': '"production"',
    },
  }).then((result) => {
    const text = (ext) => result.outputFiles.find((file) => file.path.endsWith(ext)).text;
    return { js: text('.js'), css: text('.css') };
  });
  return built;
}
