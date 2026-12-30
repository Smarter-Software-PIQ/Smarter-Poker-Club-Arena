// Bound only read-only prerequisites. A late lookup must never navigate or
// start a send. Messenger owns its own transport deadline and retry identity.
export async function rosterLookup<T>(lookup: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      lookup,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Roster Lookup Timed Out')), 15_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
