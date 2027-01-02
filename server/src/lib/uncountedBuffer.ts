/**
 * BYTES THE GARBAGE COLLECTOR IS NOT TOLD TO COUNT (2027-01-02).
 *
 * An ordinary Buffer lives outside V8's heap, but V8 counts it towards starting
 * a full collection, and a full collection of the engine's main thread stops
 * every table: a median of 432 ms on the evening of January 1, 2027. The Horse
 * history the main thread keeps is hundreds of MB that change rarely, and
 * keeping it in Buffers made collections about twice as frequent (bench, the
 * engine's own Node image: 7 in two minutes against 4).
 *
 * V8 does not count the memory of a SharedArrayBuffer (`external` in
 * process.memoryUsage(); `arrayBuffers`, which is Node's own count, still has it). Here nothing is shared:
 * the bytes stay with this thread and are freed when the Buffer is collected.
 *
 * ONLY FOR BYTES THAT ARE KEPT, under a bound of their owner's. V8 cannot see
 * them pile up, so short-lived bytes made this way would hold memory until the
 * next collection.
 */
export function uncountedBufferOfText(text: string): Buffer {
  const out = Buffer.from(new SharedArrayBuffer(Buffer.byteLength(text, 'utf8')));
  out.write(text, 'utf8');
  return out;
}

/** The same bytes, in exactly as much memory as they need. */
export function uncountedBufferOf(bytes: Uint8Array): Buffer {
  const out = Buffer.from(new SharedArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out;
}
