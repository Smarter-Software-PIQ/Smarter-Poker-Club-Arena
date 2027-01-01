import type { ClubArenaNavGroup } from '../../config/clubArenaNavigation';

export function readDrawerPaths(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

// Saved paths only reorder the current, permission-filtered catalog. A revoked
// destination or a path stamped for a different club must never be resurrected.
export function drawerDestinations(
  groups: ClubArenaNavGroup[],
  pinned: string[],
  recent: string[],
  search: string
) {
  const query = search.trim().toLowerCase();
  const remaining = new Map(
    groups.flatMap((group) => group.items.map((item) => [item.path, item] as const))
  );
  const result: ClubArenaNavGroup[] = [];
  function take(label: string, paths: string[], limit = Infinity) {
    const group: ClubArenaNavGroup = { label, items: [] };
    for (const path of paths) {
      const item = remaining.get(path);
      if (!item || !`${item.label} ${item.description}`.toLowerCase().includes(query)) continue;
      group.items.push(item);
      remaining.delete(path);
      if (group.items.length === limit) break;
    }
    if (group.items.length) result.push(group);
  }
  if (!query) {
    take('Pinned', pinned, 6);
    take('Recent', recent, 3);
  }
  for (const group of groups)
    take(
      group.label,
      group.items.map((item) => item.path)
    );
  return result;
}

// Match the deepest route, preferring a specific view (My Spin Results)
// over its parent. Context is already resolved by the workspace.
export function activeDrawerPath(paths: string[], pathname: string, search: string) {
  const current = pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);
  let best = '';
  let score = 0;
  for (const path of paths) {
    const [route, query] = path.split('?');
    const target = route.replace(/\/+$/, '') || '/';
    if (current !== target && !current.startsWith(target + '/')) continue;
    const keys = Array.from(new URLSearchParams(query)).filter(([key]) => key !== 'club');
    if (!keys.every(([k, v]) => params.get(k) === v)) continue;
    const value = target.length + keys.length;
    if (value > score) {
      best = path;
      score = value;
    }
  }
  return best;
}
