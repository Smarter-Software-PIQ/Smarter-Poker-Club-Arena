/**
 * The load hook of numberReadHook.mjs in the form module.register() takes: it runs in Node's loader thread. Used on a
 * Node that has no module.registerHooks (below 22.15; the hosted docs-readers step runs Node 20). Same instrumenting
 * code, same sources out: numberReadHook.mjs says why there are two doors.
 */
import { instrumentedEngineSource } from './numberReadInstrument.mjs';

export async function load(url, context, nextLoad) {
  const source = instrumentedEngineSource(url);
  if (source !== undefined) return { format: 'module', source, shortCircuit: true };
  return nextLoad(url, context);
}
