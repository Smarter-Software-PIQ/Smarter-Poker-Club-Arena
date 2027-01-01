type Frame = { topic: string; event: string; ref: string; payload: unknown };
type Observation = {
  sequence: number;
  elapsedMs: number;
  event: string;
  socket?: number;
  code?: number;
};

function frame(message: string | Buffer): Frame | null {
  try {
    const value = JSON.parse(typeof message === 'string' ? message : message.toString('utf8'));
    const topic = Array.isArray(value) ? value[2] : value?.topic;
    const event = Array.isArray(value) ? value[3] : value?.event;
    const ref = Array.isArray(value) ? value[1] : value?.ref;
    const payload = Array.isArray(value) ? value[4] : value?.payload;
    if (typeof topic !== 'string' || typeof event !== 'string') return null;
    if (typeof ref !== 'string' && typeof ref !== 'number') return null;
    return { topic, event, ref: String(ref), payload };
  } catch {
    return null;
  }
}

export type RevisionFate = 'suppressed' | 'interrupted' | 'missing';

/**
 * What became of one revision the database sent. A frame the routed socket saw
 * proves suppression on a live subscription. Without one, only a subscription
 * seen to end since the send explains the absence; a subscription held
 * throughout does not, and that is a lost delivery.
 */
export function revisionFate(framesSince: number, lossesSince: number): RevisionFate {
  if (framesSince > 0) return 'suppressed';
  return lossesSince > 0 ? 'interrupted' : 'missing';
}

/** Passive certification evidence. Socket creation alone never authorizes a cursor read. */
export class MissionCursorLifecycle {
  private pendingJoins = new Set<string>();
  /** Mission subscriptions the server has confirmed and nothing has ended. */
  private members = new Set<string>();
  private losses = 0;
  private lastJoinAt = -Infinity;
  private joinAwaitsRead = false;
  private credits = 0;
  private armedAt: number | null = null;
  private lastResumeAt = -Infinity;
  private observations: Observation[] = [];
  private unexplainedReads = 0;
  private joins = 0;
  private resumes = 0;
  private reads = 0;

  constructor(
    private readonly missionTopic: string,
    private readonly now = Date.now
  ) {}

  begin(): void {
    this.armedAt = this.now();
    // The read a confirmed join owes can leave the page just after arming.
    this.credits = this.joinAwaitsRead && this.now() - this.lastJoinAt < 2000 ? 1 : 0;
    this.observations = [];
    this.losses = this.unexplainedReads = this.joins = this.resumes = this.reads = 0;
    this.lastResumeAt = -Infinity;
  }

  clientMessage(socket: number, message: string | Buffer): void {
    const parsed = frame(message);
    if (parsed?.topic !== this.missionTopic) return;
    if (parsed.event === 'phx_leave') this.lose((key) => key.startsWith(`${socket}:`), socket);
    if (parsed.event !== 'phx_join') return;
    // Bound transport metadata; never retain authentication payloads or raw frames.
    if (this.pendingJoins.size >= 128)
      throw new Error('Mission join observation exceeded its bound');
    this.pendingJoins.add(`${socket}:${parsed.ref}`);
  }

  serverMessage(socket: number, message: string | Buffer): void {
    const parsed = frame(message);
    if (parsed?.topic !== this.missionTopic) return;
    const key = `${socket}:${parsed.ref}`;
    // The server names the join it ended, so an old channel's close cannot end a newer one.
    if (parsed.event === 'phx_close' || parsed.event === 'phx_error')
      this.lose((member) => member === key, socket);
    if (parsed.event !== 'phx_reply') return;
    if (!this.pendingJoins.delete(key)) return;
    if (!parsed.payload || typeof parsed.payload !== 'object') return;
    if ((parsed.payload as { status?: unknown }).status !== 'ok') return;
    this.members.add(key);
    this.lastJoinAt = this.now();
    this.joinAwaitsRead = true;
    if (this.armedAt === null) return;
    this.joins += 1;
    this.credits += 1;
    this.record('mission_join', socket);
  }

  /** Either side of a routed socket closed: every subscription on it ended there. */
  socketClosed(socket: number, code?: number): void {
    this.lose((key) => key.startsWith(`${socket}:`), socket, code);
  }

  /** Realtime has no backlog: a revision sent while this is false reaches nobody. */
  isJoined(): boolean {
    return this.members.size > 0;
  }

  resume(event: 'focus' | 'visible'): void {
    if (this.armedAt === null) return;
    const at = this.now();
    // Same event coalescing as the page's existing resume handler.
    if (at - this.lastResumeAt < 1000) return;
    this.lastResumeAt = at;
    this.resumes += 1;
    this.credits += 1;
    this.record(event);
  }

  cursorRead(): void {
    this.joinAwaitsRead = false;
    if (this.armedAt === null) return;
    this.reads += 1;
    if (this.credits > 0) this.credits -= 1;
    else this.unexplainedReads += 1;
    this.record('cursor_read');
  }

  receipt() {
    return {
      joins: this.joins,
      losses: this.losses,
      resumes: this.resumes,
      reads: this.reads,
      unexplainedReads: this.unexplainedReads,
      timeline: [...this.observations],
    };
  }

  private lose(ended: (key: string) => boolean, socket: number, code?: number): void {
    const gone = [...this.members].filter(ended);
    if (gone.length === 0) return;
    for (const key of gone) this.members.delete(key);
    if (this.armedAt === null) return;
    this.losses += 1;
    this.record('mission_lost', socket, code);
  }

  private record(event: string, socket?: number, code?: number): void {
    if (this.observations.length >= 512)
      throw new Error('Mission lifecycle observation exceeded its bound');
    this.observations.push({
      sequence: this.observations.length + 1,
      elapsedMs: this.now() - this.armedAt!,
      event,
      ...(socket === undefined ? {} : { socket }),
      ...(code === undefined ? {} : { code }),
    });
  }
}
