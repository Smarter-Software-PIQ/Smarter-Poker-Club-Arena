/**
 * A LIVE CLIENT'S PUBLISHER IS READ WHEN IT HAS FINISHED (2026-12-25).
 *
 * The publisher installs the client on the origin and then spends up to three
 * minutes proving it. A proof that pins the live client in that time read a run
 * that was still in progress and failed with "lacks a successful protected
 * publisher", for a publisher that succeeded one second later (proof
 * 51732516296 at 05:33:28 UTC, publisher 51731029006 finished 05:33:29) and
 * five seconds later (proof 51727367651, publisher 51722882592).
 *
 * So a run still going is waited for, and only a finished one is judged. The
 * caller keeps every rule it had: a publisher that failed, was cancelled or is
 * still going after the wait is refused.
 */
export const PUBLISHER_WAIT_MS = 15_000;
export const PUBLISHER_READS = 25; // about six minutes

export async function finishedPublisherRun(
  read,
  {
    reads = PUBLISHER_READS,
    waitMs = PUBLISHER_WAIT_MS,
    sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
    log = console.log,
  } = {}
) {
  let run = await read();
  for (let n = 1; n < reads && run?.status !== 'completed'; n += 1) {
    if (n === 1) log(`Publisher run ${run?.id} is still ${run?.status}; waiting for it to finish.`);
    await sleep(waitMs);
    run = await read();
  }
  return run;
}
