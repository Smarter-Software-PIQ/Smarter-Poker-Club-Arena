/**
 * GitHub answers 502, 429 or nothing for a moment several times a day. A read is
 * asked three times, two and four seconds apart; any other refusal is thrown as it
 * is. Never put a request that creates something in here: the first one may have
 * worked, and the second makes another.
 */
export async function patiently(ask, wait = (ms) => new Promise((done) => setTimeout(done, ms))) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await ask();
    } catch (error) {
      const passing = /HTTP (5\d\d|429)|timeout|reset/i.test(
        String(error?.stderr || error?.message)
      );
      if (attempt === 3 || !passing) throw error;
      await wait(2000 * attempt);
    }
  }
}

/** At most eight requests at a time. */
export async function each(list, work) {
  const out = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await work(list[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, list.length) }, worker));
  return out;
}
