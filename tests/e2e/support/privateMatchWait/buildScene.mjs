/**
 * Bundles the real TablePage for
 * tests/e2e/css/a-private-match-waits-on-its-own-page.spec.ts, swapping only
 * src/lib/supabase.ts and src/hooks/useAuthUser.ts, with every stylesheet the
 * page imports in the app's cascade order. Same method as tableSurfaces.
 *
 * buildOfflineScene bundles any other fixture the same way: the fixture's folder holds its own
 * supabaseStub.ts and authStub.ts (tests/e2e/support/lobbyInvite).
 */
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GLOBAL_SHEETS } from '../tableSurfaces/buildTableSurfaces.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const buildPrivateMatchScene = (root) => buildOfflineScene(root, HERE);

export async function buildOfflineScene(root, here) {
  const swaps = [
    [/[\\/]src[\\/]lib[\\/]supabase(\.ts)?$/, resolve(here, 'supabaseStub.ts')],
    [/[\\/]src[\\/]hooks[\\/]useAuthUser(\.ts)?$/, resolve(here, 'authStub.ts')],
  ];
  const built = await build({
    entryPoints: [resolve(here, 'fixture.tsx')],
    absWorkingDir: root,
    bundle: true,
    write: false,
    jsx: 'automatic',
    metafile: true,
    format: 'iife',
    platform: 'browser',
    outfile: 'private-match.js',
    logLevel: 'silent',
    alias: { '@': resolve(root, 'src') },
    plugins: [
      {
        name: 'private-match-offline',
        setup(b) {
          // Vite's ?worker has no esbuild meaning; nothing under test uses one.
          b.onResolve({ filter: /\?worker$/ }, (args) => ({
            path: args.path,
            namespace: 'worker',
          }));
          b.onLoad({ filter: /.*/, namespace: 'worker' }, () => ({
            contents:
              'export default class { postMessage() {} terminate() {} addEventListener() {} removeEventListener() {} }',
          }));
          b.onResolve({ filter: /(supabase|useAuthUser)$/ }, (args) => {
            if (args.importer.startsWith(here)) return undefined;
            const full = args.path.startsWith('@/')
              ? resolve(root, 'src', args.path.slice(2))
              : resolve(args.resolveDir, args.path);
            for (const [re, to] of swaps) if (re.test(full)) return { path: to };
            return undefined;
          });
        },
      },
    ],
    loader: {
      '.css': 'empty',
      '.module.css': 'empty',
      '.png': 'dataurl',
      '.webp': 'dataurl',
      '.svg': 'dataurl',
      '.jpg': 'dataurl',
      '.mp3': 'empty',
      '.wav': 'empty',
    },
    banner: { js: 'var __glob = function () { return {}; };' },
    define: {
      'import.meta.glob': '__glob',
      'import.meta.env': JSON.stringify({
        VITE_SUPABASE_URL: 'https://offline.fixture',
        VITE_SUPABASE_ANON_KEY: 'fixture',
        VITE_GAME_SERVER_URL: 'https://engine.fixture',
        BASE_URL: '/',
        DEV: false,
        PROD: true,
        MODE: 'test',
      }),
      'process.env.NODE_ENV': '"production"',
    },
  });
  // CSS modules are not hashed here; the page under test uses none.
  const sheets = new Set([
    'src/styles/design-tokens.css',
    ...GLOBAL_SHEETS,
    ...Object.keys(built.metafile.inputs).filter(
      (file) => file.endsWith('.css') && !file.endsWith('.module.css')
    ),
  ]);
  const css = [...sheets].map((file) =>
    readFileSync(resolve(root, file), 'utf8')
      .replace(/^\s*@import[^;]*;/gm, '')
      // Art beside a sheet is addressed from it; the scene serves the repository's files.
      .replace(/url\((['"]?)(\.\.?\/[^'")]+)\1\)/g, (_, q, path) => {
        const at = resolve(root, dirname(file), path);
        return `url(/__repo${at.slice(root.length)})`;
      })
  );
  return { js: built.outputFiles.find((f) => f.path.endsWith('.js')).text, css: css.join('\n') };
}
