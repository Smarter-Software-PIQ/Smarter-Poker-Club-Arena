/**
 * WHICH CONSTANTS DOES A DECISION REALLY READ? A Node load hook (sweepF, 2026-12-25; see numberReach.ts).
 *
 *   ENGINE_DIR=<server/src/engine> node --import tsx --import <this file> <runner>
 *
 * Every engine module is instrumented in memory as it loads: each read of a top-level `const` (its own or an imported
 * one, renamed or not) and of a JSON import is reported to globalThis.__numberRead(id). Files on disk are not touched, so
 * the policy digests, which hash sources from disk, do not move, and the decisions are the same (checked on 128 production
 * PLO6 decisions when it was written). Reads during module load are not decisions: the runner sets the listener after it.
 *
 * IT RUNS ON EVERY NODE THE REPOSITORY'S CHECKS RUN (2026-12-26; docs/horse-root-causes.d/a-test-helper-ran-only-on-new-node.md).
 * It was written with `import { registerHooks } from 'node:module'`, which exists from Node 22.15. The hosted step
 * "A docs change runs the tests that read it" runs this law on Node 20, where that import is a SyntaxError before one
 * line runs, so every pull request that changed docs/horse-option-authority.d was refused. module.registerHooks is used
 * where it exists (in thread, synchronous); otherwise module.register (Node 20.6+, loader thread). Both hand Node the
 * output of the same instrument(), and the listener globalThis.__numberRead lives in the main thread either way.
 * NUMBER_READ_HOOK_DOOR=register forces the second door on a newer Node, so one machine can compare the two.
 * Laws: testing/oldestCiNode/aServerSourceStartsOnTheOldestCiNode.law.test.ts (no source names what the oldest Node
 * lacks) and case 3 of aPlo6DecisionReadsNoPlo45Number.law.test.ts (the second door reports the same constants).
 */
import * as nodeModule from 'node:module';
import { instrumentedEngineSource } from './numberReadInstrument.mjs';

globalThis.__numberRead ??= () => {};

const door =
  process.env.NUMBER_READ_HOOK_DOOR ||
  (typeof nodeModule.registerHooks === 'function' ? 'registerHooks' : 'register');
if (door === 'registerHooks') {
  nodeModule.registerHooks({
    load(url, context, nextLoad) {
      const source = instrumentedEngineSource(url);
      if (source !== undefined) return { format: 'module', source, shortCircuit: true };
      return nextLoad(url, context);
    },
  });
} else if (door === 'register') {
  nodeModule.register('./numberReadLoader.mjs', import.meta.url);
} else {
  throw new Error(`NUMBER_READ_HOOK_DOOR=${door}: registerHooks or register`);
}
globalThis.__numberReadDoor = door;
