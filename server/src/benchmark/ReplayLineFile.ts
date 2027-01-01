/**
 * THE REPLAY'S OUTPUT, WRITTEN AS IT IS MADE (2026-12-25, PLO lead-26 worker identity44).
 *
 * The first line of a replay's output says how it ran (meta), and is known only when the last node is done, so
 * scripts/horse-memory-replay.ts kept every line in memory until then. A people job of 22,485 nodes and ten arms made
 * 653 MB of lines; its control job, 111,599 nodes, ran out of an 8 GB heap after 2 hours 45 minutes. The lines now go
 * to `<out>.body` in pieces of a few megabytes and `finish` joins the two. The file is byte for byte what it was.
 */
import {
  appendFileSync,
  closeSync,
  createReadStream,
  createWriteStream,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { pipeline } from 'node:stream/promises';

const PIECE = 4 * 1024 * 1024;

export class ReplayLineFile {
  readonly body: string;
  private readonly fd: number;
  private piece: string[] = [];
  private size = 0;
  private count = 0;

  /** `seen` looks at each line as it passes; it keeps none. */
  constructor(
    private readonly out: string,
    private readonly seen?: (line: unknown) => void
  ) {
    this.body = `${out}.body`;
    this.fd = openSync(this.body, 'w');
  }

  /** Lines written so far (the meta line is not one). */
  get lines(): number {
    return this.count;
  }

  add(line: unknown): void {
    this.seen?.(line);
    const text = `${JSON.stringify(line)}\n`;
    this.piece.push(text);
    this.size += text.length;
    this.count++;
    if (this.size >= PIECE) this.flush();
  }

  private flush(): void {
    if (this.piece.length) appendFileSync(this.fd, this.piece.join(''));
    this.piece = [];
    this.size = 0;
  }

  /** The meta line, then every line in order; the body file is gone when this resolves. */
  async finish(meta: unknown): Promise<void> {
    this.flush();
    closeSync(this.fd);
    writeFileSync(this.out, `${JSON.stringify({ meta })}\n`);
    await pipeline(createReadStream(this.body), createWriteStream(this.out, { flags: 'a' }));
    rmSync(this.body);
  }
}
