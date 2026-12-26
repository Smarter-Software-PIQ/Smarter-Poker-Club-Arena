import './MicroTasksGuide.css';

export interface PromoFind {
  id: string;
  name: string;
  kind: 'Promo' | 'Free Event' | 'Task';
}

const SHOWN = 6;

/** The names that contain what was typed, promos and events before tasks. */
function matchFinds(finds: readonly PromoFind[], query: string): PromoFind[] {
  const wanted = query.trim().toLowerCase();
  return wanted ? finds.filter((find) => find.name.toLowerCase().includes(wanted)) : [];
}

/** The page's one search box. A press on a match goes to it. */
export default function PromoSearch({
  query,
  onQuery,
  finds,
  onPick,
  tasksBelow,
  onAllTasks,
}: {
  query: string;
  onQuery: (query: string) => void;
  finds: readonly PromoFind[];
  onPick: (find: PromoFind) => void;
  /** The task list under the box is already showing the matching tasks. */
  tasksBelow: boolean;
  onAllTasks: () => void;
}) {
  const matches = matchFinds(finds, query);
  const tasks = matches.filter((find) => find.kind === 'Task');
  const others = matches.filter((find) => find.kind !== 'Task');
  const listed = tasksBelow
    ? others.slice(0, SHOWN)
    : [...others.slice(0, SHOWN), ...tasks.slice(0, Math.max(3, SHOWN - others.length))];
  const typed = query.trim().length > 0;
  return (
    <div className="promo-search" role="search" aria-label="Promotions">
      <div className="promo-search__box">
        <input
          type="text"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          className="arena-ops-well"
          aria-label="Search Promos, Free Events And Tasks"
          placeholder="Search Promos, Events And Tasks"
          value={query}
          onChange={(event) => onQuery(event.target.value)}
        />
        {typed && (
          <button type="button" aria-label="Clear Search" onClick={() => onQuery('')}>
            Clear
          </button>
        )}
      </div>
      {typed && listed.length > 0 && (
        <ul aria-label="Search Results">
          {listed.map((find) => (
            <li key={`${find.kind}:${find.id}`}>
              <button type="button" className="arena-ledger-row" onClick={() => onPick(find)}>
                <span>{find.name}</span>
                <small>{find.kind}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
      {typed && !tasksBelow && tasks.length > listed.length - Math.min(others.length, SHOWN) && (
        <div className="arena-switch">
          <button type="button" onClick={onAllTasks}>
            See All {tasks.length.toLocaleString('en-US')} Matching Tasks
          </button>
        </div>
      )}
      {typed && matches.length === 0 && !tasksBelow && (
        <p role="status">Nothing On This Page Has That Name</p>
      )}
    </div>
  );
}
