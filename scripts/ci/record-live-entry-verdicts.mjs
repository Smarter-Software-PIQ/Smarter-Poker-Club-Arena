#!/usr/bin/env node
/**
 * Hands each live entry answer to record-post-deploy-verdict.mjs on its own
 * alert (2026-12-24). That recorder owns every rule about opening, bumping and
 * resolving an episode; this only names the three. All three are recorded even
 * when one cannot be, and an answer that was not recorded fails the job.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALERTS } from './hold-publish-while-entry-is-failing.mjs';

const LABEL = {
  'sign-in': 'A player can sign in and enter Club Arena',
  registration: 'A player can open tournament registration',
  cashier: 'A player can open the cashier and its statements',
};

export function recorderEnv(lane, result, env) {
  if (!['success', 'failure', 'non-verdict'].includes(result))
    throw new Error(`${lane} has no answer to record`);
  let detail = [];
  try {
    detail = JSON.parse(env.ENTRY_DETAIL || '{}')[lane] ?? [];
  } catch {
    detail = ['the failing check could not be read from the run'];
  }
  const failed = result === 'failure';
  return {
    ALERT_NAME: ALERTS[lane],
    LANES: `${failed ? 'failure' : 'success'}|${LABEL[lane]}`,
    // A real entry failure still pages. Only a stable observation can lift it.
    NON_VERDICT_LANES: result === 'non-verdict' || (!failed && env.ENTRY_WINDOW_CERTIFIED !== 'true') ? LABEL[lane] : '',
    FAILURE_DETAIL: failed
      ? [
          ...detail,
          'Client publishing is held until this passes or a fix names itself in ops/live-check-fixes.json (PUBLISHING.md).',
        ].join('\n')
      : '',
  };
}

function main() {
  const recorder = fileURLToPath(new URL('./record-post-deploy-verdict.mjs', import.meta.url));
  const env = process.env;
  const answers = { 'sign-in': env.SIGN_IN, registration: env.REGISTRATION, cashier: env.CASHIER };
  for (const [lane, result] of Object.entries(answers)) {
    console.log(`${lane}: ${result || 'no answer'}`);
    try {
      const run = spawnSync(process.execPath, [recorder], {
        stdio: 'inherit',
        timeout: 90_000,
        env: { ...env, ...recorderEnv(lane, result, env) },
      });
      if (run.status !== 0) process.exitCode = run.status || 3;
    } catch (error) {
      console.error(`COULD NOT TELL  ${error.message}`);
      process.exitCode = 3;
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
