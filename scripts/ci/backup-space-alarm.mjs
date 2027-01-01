#!/usr/bin/env node
/**
 * Says when the Backup host is running out of room for the file backup.
 *
 * WHY (2026-12-28). A 170 GB bucket took the host from 247 to 90 GiB free in two
 * days and nothing said so. The two limits that existed only refuse: the copy at
 * 40 GiB free, the engine certification at 12.
 *
 * The level comes from `space_reading` in scripts/dr/storage_backup.py. This
 * keeps ONE issue labelled `backup-space`: opened when room is short, rewritten
 * on every reading, commented on only when the level changes, closed by the
 * first reading with enough room. It reports; it frees nothing.
 *
 * Needs READING (that function's JSON), GH_TOKEN_ISSUES and GITHUB_REPOSITORY.
 */
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const LABEL = 'backup-space';
const LEVELS = new Set(['ok', 'warning', 'critical']);
const gib = (n) => `${Math.floor(n / 1024 ** 3).toLocaleString('en-US')} GiB`;
const levelMark = (level) => `<!-- backup-space:${level} -->`;

/** Pure. What to do, given the reading and the open issue (or null). */
export function decide(reading, open, runUrl) {
  const numbers = [
    'free_bytes',
    'floor_bytes',
    'room_bytes',
    'pace_bytes_a_day',
    'added_7d_bytes',
    'added_30d_bytes',
  ];
  if (
    !LEVELS.has(reading?.level) ||
    numbers.some((k) => !Number.isFinite(reading[k])) ||
    reading.pace_bytes_a_day <= 0
  ) {
    throw new Error('the space reading is incomplete: room unknown, not enough');
  }
  const { level } = reading;
  const facts =
    `${gib(reading.free_bytes)} free, ${gib(reading.room_bytes)} of it usable: the copy stops at ` +
    `${gib(reading.floor_bytes)}. At the pace now that is ` +
    `${Math.floor(reading.room_bytes / reading.pace_bytes_a_day)} days. Uploads added ${gib(reading.added_7d_bytes)} in 7 days and ` +
    `${gib(reading.added_30d_bytes)} in 30.`;
  if (level === 'ok') {
    return open
      ? { action: 'close', comment: `Enough room again. ${facts}\n\n${runUrl}` }
      : { action: 'none' };
  }
  const title =
    level === 'critical'
      ? 'Backup host: less than a week of room left for the file backup'
      : 'Backup host: less than a month of room left for the file backup';
  const body = [
    levelMark(level),
    facts,
    '',
    `Most of the last 30 days is \`${reading.biggest_bucket}\` (${gib(reading.biggest_bucket_30d_bytes)}).`,
    '',
    'When the room is gone, new uploaded files stop getting a second copy. Database backups are not on this host and are not affected.',
    '',
    'What fixes it is more space (a larger disk or a Hetzner Storage Box). Do not delete backups to make room. See `docs/dr/STORAGE-BACKUP.md`.',
    '',
    `Last reading: ${runUrl}`,
  ].join('\n');
  if (!open) return { action: 'create', title, body };
  const changed = !String(open.body ?? '').includes(levelMark(level));
  return { action: 'update', title, body, comment: changed ? `Now ${level}. ${facts}` : null };
}

export async function run(env, request) {
  const issues = `/repos/${env.GITHUB_REPOSITORY}/issues`;
  const reading = JSON.parse(env.READING);
  const found = await request('GET', `${issues}?state=open&labels=${LABEL}&per_page=1`);
  if (!Array.isArray(found)) throw new Error('the open issues could not be read');
  const open = found[0] ?? null;
  const runUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
  const todo = decide(reading, open, runUrl);
  if (todo.action === 'create') {
    await request('POST', issues, { title: todo.title, body: todo.body, labels: [LABEL] });
  } else if (open) {
    if (todo.comment)
      await request('POST', `${issues}/${open.number}/comments`, { body: todo.comment });
    await request(
      'PATCH',
      `${issues}/${open.number}`,
      todo.action === 'close' ? { state: 'closed' } : { title: todo.title, body: todo.body }
    );
  }
  return todo.action;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = await run(process.env, async (method, path, payload) => {
    const res = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${process.env.GH_TOKEN_ISSUES}`,
        Accept: 'application/vnd.github+json',
      },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method} ${path}`);
    return res.json();
  });
  console.log(`backup space: ${action}`);
}
