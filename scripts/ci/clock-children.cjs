/**
 * Loaded by scripts/ci/clock-tests.mjs into Node before a test runs. A test
 * that starts a program with an environment of its own (`env: { PATH }`) would
 * start it at the real time while the test itself runs at the moved one, and
 * fail for that alone. This gives every such program the same moved clock.
 */
const child = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const { promisify } = require('node:util');

const CLOCK = Object.fromEntries(
  ['LD_PRELOAD', 'FAKETIME', 'FAKETIME_DONT_FAKE_MONOTONIC', 'DONT_FAKE_MONOTONIC', 'NO_FAKE_STAT']
    .filter((name) => process.env[name])
    .map((name) => [name, process.env[name]])
);

const moved = (real) =>
  function (...args) {
    return real.apply(
      this,
      args.map((arg) =>
        arg && typeof arg === 'object' && !Array.isArray(arg) && arg.env
          ? { ...arg, env: { ...CLOCK, ...arg.env } }
          : arg
      )
    );
  };

for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  const real = child[name];
  child[name] = moved(real);
  // exec and execFile keep a second form of themselves for util.promisify.
  if (real[promisify.custom]) child[name][promisify.custom] = moved(real[promisify.custom]);
}
syncBuiltinESMExports();
