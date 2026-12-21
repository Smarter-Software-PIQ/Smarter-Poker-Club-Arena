export interface RequestPacerOptions {
  maxPerWindow: number;
  windowMs?: number;
  gapMs?: number;
  leadMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}
export interface RequestPacer {
  schedule(key: string, run: () => unknown): void;
  note(): void;
  pauseFor(ms: number): void;
  pending(key: string): boolean;
  used(): number;
  cancel(key: string): void;
  clear(): void;
}
export function createRequestPacer(options: RequestPacerOptions): RequestPacer;
export function retryAfterMs(failure: unknown, fallbackMs?: number): number;
