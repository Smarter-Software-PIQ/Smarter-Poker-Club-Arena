/**
 * Notifications that repeat (the same type and title, back to back in the
 * list, such as a daily "Daily Missions Are Live") fold behind their newest
 * row. Nothing is merged or hidden for good: every row keeps its own read,
 * delete and options handling, and the folded rows open with one tap.
 */
export interface RepeatGroup<T> {
  head: T;
  rest: T[];
}

export function repeatKey(n: { type?: string | null; title?: string | null }): string {
  return `${(n.type ?? '').trim()}\u0000${(n.title ?? '').trim()}`;
}

/** Consecutive rows sharing a key form one group, newest first as given. */
export function groupRepeats<T extends { type?: string | null; title?: string | null }>(
  rows: readonly T[]
): RepeatGroup<T>[] {
  const groups: RepeatGroup<T>[] = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && repeatKey(last.head) === repeatKey(row) && (row.type ?? '') !== '') {
      last.rest.push(row);
    } else {
      groups.push({ head: row, rest: [] });
    }
  }
  return groups;
}

export type RepeatItem<T> =
  | { kind: 'row'; row: T }
  | { kind: 'more'; headId: string; count: number; unread: number };

/** Rows to draw: each head, then either its folded rows or one "more" key. */
export function flattenRepeats<
  T extends { id: string; type?: string | null; title?: string | null },
>(
  rows: readonly T[],
  expanded: ReadonlySet<string>,
  isUnread: (row: T) => boolean
): RepeatItem<T>[] {
  const items: RepeatItem<T>[] = [];
  for (const g of groupRepeats(rows)) {
    items.push({ kind: 'row', row: g.head });
    if (g.rest.length === 0) continue;
    if (expanded.has(g.head.id)) {
      for (const r of g.rest) items.push({ kind: 'row', row: r });
    } else {
      items.push({
        kind: 'more',
        headId: g.head.id,
        count: g.rest.length,
        unread: g.rest.filter(isUnread).length,
      });
    }
  }
  return items;
}
