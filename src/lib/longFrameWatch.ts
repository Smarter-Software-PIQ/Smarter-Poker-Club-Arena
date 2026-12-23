/**
 * WHAT THE PAGE WAS DOING WHEN IT COULD NOT RUN (2026-12-22).
 *
 * "Table Display Fell Behind The Engine" began carrying `stuckMs` (how long
 * the page could not run a zero-delay timer) and `slowestEventMs` (how long
 * its own listener took) on 2026-12-22. The first two reports, minutes after
 * that shipped, came from an Android phone with 8 cores and 4 GB, enhanced
 * view already off: stuck for 1,529 ms and 3,348 ms, slowest event 1 ms. The
 * listener was instant; something else held the page for seconds. That is a
 * measurement of THAT it was held, not of what held it.
 *
 * The browser can say what. A long animation frame entry (Chrome 123 and
 * later, which is what those phones run) lists the scripts that ran in a
 * frame longer than 50 ms, with who invoked each, the function, the file and
 * the character position in it, and how much of the frame was style and
 * layout rather than script. This module keeps the single worst frame of the
 * last 30 seconds so the fell-behind report can carry it.
 *
 * It observes and remembers; it changes nothing the player sees. A browser
 * without the entry type (Safari, Firefox, older Chrome) simply never has a
 * note, and the report goes out exactly as it did.
 */

export interface LongFrameNote {
  /** The whole frame, start to end. */
  longFrameMs: number;
  /** How long the frame blocked input, as the browser counts it. */
  longFrameBlockedMs: number;
  /** Style and layout at the end of the frame (not script). */
  longFrameLayoutMs: number;
  /** Up to three scripts, longest first: "<ms>ms <invokerType> <invoker> <function> <file>:<char>". */
  longFrameScripts: string[];
}

/** A frame older than this explains nothing about a report filed now. */
export const LONG_FRAME_KEEP_MS = 30_000;
const SCRIPTS_KEPT = 3;
const SCRIPT_TEXT_MAX = 150;

let worst: { at: number; note: LongFrameNote } | null = null;
let watching = false;

/** The file name of a script address: no origin, no folders, no query. */
function fileOf(url: unknown): string {
  if (typeof url !== 'string' || url.length === 0) return '';
  const path = url.split(/[?#]/)[0];
  return path.slice(path.lastIndexOf('/') + 1);
}

function describeScript(script: unknown): string {
  const s = (script ?? {}) as Record<string, unknown>;
  const where = fileOf(s.sourceURL);
  const at = Number(s.sourceCharPosition);
  const parts = [
    `${Math.round(Number(s.duration) || 0)}ms`,
    typeof s.invokerType === 'string' ? s.invokerType : '',
    // An invoker can be a script address: keep its file name only.
    typeof s.invoker === 'string'
      ? /^https?:/i.test(s.invoker)
        ? fileOf(s.invoker)
        : s.invoker
      : '',
    typeof s.sourceFunctionName === 'string' ? s.sourceFunctionName : '',
    where ? (Number.isFinite(at) && at >= 0 ? `${where}:${at}` : where) : '',
  ];
  return parts
    .filter((part) => part.length > 0)
    .join(' ')
    .slice(0, SCRIPT_TEXT_MAX);
}

/** Remember this frame if it is the worst of the last 30 seconds. Never throws. */
export function noteLongAnimationFrame(entry: unknown, now: number = Date.now()): void {
  try {
    const e = (entry ?? {}) as Record<string, unknown>;
    const duration = Number(e.duration);
    if (!Number.isFinite(duration) || duration <= 0) return;
    const longFrameMs = Math.round(duration);
    if (worst && now - worst.at < LONG_FRAME_KEEP_MS && worst.note.longFrameMs >= longFrameMs)
      return;
    const end = Number(e.startTime) + duration;
    const layoutStart = Number(e.styleAndLayoutStart);
    const longFrameLayoutMs =
      Number.isFinite(end) && Number.isFinite(layoutStart) && layoutStart > 0
        ? Math.max(0, Math.round(end - layoutStart))
        : 0;
    const scripts = Array.isArray(e.scripts) ? [...(e.scripts as unknown[])] : [];
    const duration_of = (s: unknown) => Number((s as { duration?: unknown })?.duration) || 0;
    worst = {
      at: now,
      note: {
        longFrameMs,
        longFrameBlockedMs: Math.max(0, Math.round(Number(e.blockingDuration) || 0)),
        longFrameLayoutMs,
        longFrameScripts: scripts
          .sort((a, b) => duration_of(b) - duration_of(a))
          .slice(0, SCRIPTS_KEPT)
          .map(describeScript),
      },
    };
  } catch {
    /* a diagnostic never disturbs the table */
  }
}

/** The worst frame of the last 30 seconds, handed over once. Null when there is none. */
export function takeRecentLongFrame(now: number = Date.now()): LongFrameNote | null {
  const kept = worst;
  worst = null;
  if (!kept || now - kept.at >= LONG_FRAME_KEEP_MS) return null;
  return kept.note;
}

/** Start listening, once per page. A browser without the entry type does nothing. */
export function watchLongFrames(): void {
  if (watching) return;
  watching = true;
  try {
    if (typeof PerformanceObserver === 'undefined') return;
    const types = (PerformanceObserver as unknown as { supportedEntryTypes?: readonly string[] })
      .supportedEntryTypes;
    if (!Array.isArray(types) || !types.includes('long-animation-frame')) return;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) noteLongAnimationFrame(entry);
    }).observe({ type: 'long-animation-frame' });
  } catch {
    /* a browser that refuses is a browser without the note */
  }
}

/** Test-only: forget the kept frame and allow a fresh watch. */
export function __resetLongFrameWatchForTests(): void {
  worst = null;
  watching = false;
}
